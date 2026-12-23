// Note persistence using @tik-choco/mistlib-web from npm, backed by
// mistlib's content-addressed P2P storage (storage_add / storage_get).
//
// mistlib is content-addressed only — it has no concept of a note "list",
// "id", or folder, just CIDs. So we keep a small local index (id ->
// title/cid/updatedAt/folderId) and a folder list in localStorage, and use
// mistlib purely as the durable byte store.

import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { ensureMistNode } from "./mistNode";
import { clearHistory, listVersions, recordVersion } from "./noteHistory";
import { notifyNoteChange } from "./noteChanges";
import { initializeMetadata, nextTimestamp, readTombstones, TOMBSTONES_KEY, validTimestamp, type Tombstones } from "./vault/metadata";
import { recordDepartures } from "./folderDepartures";
import { writeStores } from "./vault/storage";
import { DELETIONS_KEY, deletedScopes, folderRestorePending, MIGRATIONS_KEY, migratingFolders, RETIRED_KEY, retiredFolders } from "./vault/folderLifecycle";
import { retainedNotes, TRANSFERS_KEY } from "./vault/transfers";
import { latestNoteEdits, unfileDeletedFolderNote } from "./vault/folderDeletion";
import { folderAliases, remapFolderJournals } from "./folderIdentity";
import { mergeRecords } from "./vault/merge";
import { indexFolder, pendingRotations, PENDING_ROTATIONS_KEY, readScopeConfigs, roomRevoked } from "./vault/indexMetadata";

const INDEX_KEY = "tc-note:index";
const FOLDERS_KEY = "tc-note:folders";

export interface NoteMeta {
  id: string;
  title: string;
  cid: string | null;
  updatedAt: number;
  favorite: boolean;
  /** short plain-text snippet of the note body, kept for list display + search */
  preview: string;
  /** null = unfiled (no folder) */
  folderId: string | null;
  /** Revision of the move to this folder or to Unfiled. Body edits preserve it. */
  membershipAt?: number;
  /** The previous folder when a deletion automatically moved this note to Unfiled. */
  unfiledByFolderDeletion?: string;
}

export interface Folder {
  id: string;
  name: string;
  /** null = top-level folder */
  parentId: string | null;
  /** Realtime room and vault scope. Older backups may omit it. */
  roomId?: string | null;
  shared?: boolean;
  /** Temporary local identity until an invite receives its first root record. */
  awaitingRoot?: boolean;
  /** Local provenance only. Invited and discovered folders adopt the creator's vault config. */
  authorVaultDefault?: boolean;
  createdAt?: number;
  /** Latest filed-note revision observed in a compact index. */
  indexContentAt?: number;
  updatedAt?: number;
}

/**
 * How a note is shared, as the sidebar shows it:
 *   - "live"   — the session is connected to this note's room right now.
 *   - "manual" — the user shared this note explicitly (share button, invite
 *                link, join-by-id) but isn't connected to it at the moment.
 *   - "folder" — the note sits in a shared folder, so opening it starts
 *                collaborating even though the note itself was never shared.
 *   - "local"  — not shared at all.
 * Ranked, not a set: a note can qualify for several at once and the most
 * specific one wins, so a row never has to show two markers.
 */
export type NoteShareState = "live" | "manual" | "folder" | "local";

export function noteShareState(
  note: Pick<NoteMeta, "id" | "folderId">,
  folders: Folder[],
  manuallySharedNoteIds: ReadonlySet<string>,
  connectedNoteId: string | null,
): NoteShareState {
  if (connectedNoteId === note.id) return "live";
  if (manuallySharedNoteIds.has(note.id)) return "manual";
  const folder = note.folderId ? folders.find((f) => f.id === note.folderId) : undefined;
  if (folder?.shared) return "folder";
  return "local";
}

function loadIndex(): NoteMeta[] {
  try {
    const raw = localStorage.getItem(INDEX_KEY);
    if (!raw) return [];
    const notes = JSON.parse(raw) as NoteMeta[];
    // tolerate notes saved before folders existed
    return notes.map((n) => ({ ...n, folderId: n.folderId ?? null }));
  } catch {
    return [];
  }
}

function commitLocalChange(key: string, value: unknown, tombstones: Tombstones, tombstonesChanged: boolean, changed: boolean, departures: Record<string, string> = {}) {
  // Remove records before adding tombstones, then roll back both if either write fails.
  writeStores({ [key]: JSON.stringify(value),
    ...(tombstonesChanged ? { [TOMBSTONES_KEY]: JSON.stringify(tombstones) } : {}), ...departures }, true);
  if (changed) notifyNoteChange("local");
}

function prepareIndex(index: NoteMeta[], tombstones: Tombstones, before = loadIndex()) {
  const previous = new Map(before.map((note) => [note.id, note]));
  let changed = false;
  let tombstonesChanged = false;
  for (const note of index) {
    const old = previous.get(note.id);
    previous.delete(note.id);
    if (!old || old.title !== note.title || old.cid !== note.cid ||
        old.folderId !== note.folderId || old.favorite !== note.favorite) {
      note.updatedAt = nextTimestamp(old?.updatedAt ?? 0, tombstones.notes[note.id] ?? 0);
      if ((old || note.folderId) && note.folderId !== old?.folderId) note.membershipAt = note.updatedAt;
      else if (old?.membershipAt !== undefined) note.membershipAt = old.membershipAt;
      else delete note.membershipAt;
      delete note.unfiledByFolderDeletion;
      changed = true;
      if (Object.hasOwn(tombstones.notes, note.id)) {
        delete tombstones.notes[note.id];
        tombstonesChanged = true;
      }
    } else {
      note.updatedAt = old.updatedAt;
      if (old.membershipAt !== undefined) note.membershipAt = old.membershipAt;
      if (old.unfiledByFolderDeletion) note.unfiledByFolderDeletion = old.unfiledByFolderDeletion;
    }
  }
  for (const note of previous.values()) {
    const versions = listVersions(note.id);
    const historyTimes = Array.isArray(versions)
      ? versions.map((version) => version?.at).filter((at) => validTimestamp(at)) : [];
    tombstones.notes[note.id] = nextTimestamp(note.updatedAt ?? 0, tombstones.notes[note.id] ?? 0, ...historyTimes);
    changed = true;
    tombstonesChanged = true;
  }
  return { changed, tombstonesChanged };
}

function saveIndex(index: NoteMeta[]) {
  initializeMetadata();
  const tombstones = readTombstones();
  const before = loadIndex();
  const { changed, tombstonesChanged } = prepareIndex(index, tombstones, before);
  commitLocalChange(INDEX_KEY, index, tombstones, tombstonesChanged, changed,
    recordDepartures(before, index, [], [], tombstones));
}

function readFolders(): Folder[] {
  try {
    const raw = localStorage.getItem(FOLDERS_KEY);
    return raw ? JSON.parse(raw) as Folder[] : [];
  } catch {
    return [];
  }
}

export function migrateFolderRooms(): Folder[] {
  const folders = readFolders();
  const reserved = new Set(folders.map(folder => folder.roomId));
  if (reserved.size === folders.length && folders.every(f => f.roomId && f.shared !== undefined)) return folders;
  const scopedRooms = new Set(folders.filter(f => f.shared !== undefined).map(f => f.roomId));
  const seenLegacy = new Set(scopedRooms);
  const migrating = migratingFolders();
  let changed = false;
  // Local storage order breaks ties, including old records without a timestamp.
  for (const f of [...folders].sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))) {
    if (!f.roomId || f.shared === undefined) {
      f.shared ??= !!f.roomId;
      // Before scoped sync, the same base room was valid on otherwise
      // independent folders because each note used a derived room.
      if (!f.roomId || seenLegacy.has(f.roomId)) {
        do { f.roomId = crypto.randomUUID(); } while (reserved.has(f.roomId));
        reserved.add(f.roomId);
      }
      f.authorVaultDefault = true;
      migrating.add(f.id);
      changed = true;
    }
    seenLegacy.add(f.roomId);
  }
  const collapsed = collapseFolders(folders, migrating);
  if (!collapsed && !changed) return folders;
  const merged = collapsed?.folders ?? folders;
  writeStores({ [MIGRATIONS_KEY]: JSON.stringify([...migrating]), ...collapsed?.updates, [FOLDERS_KEY]: JSON.stringify(merged) });
  return merged;
}

function collapseFolders(folders: Folder[], migrating = migratingFolders()) {
  const { aliases, canonical } = folderAliases(folders);
  if (!aliases.size) return;
  const mapId = (id: string | null) => id === null ? null : aliases.get(id) ?? id;
  const normalized = folders.map(f => {
    const id = mapId(f.id)!;
    const parent = mapId(f.parentId);
    return { ...f, id, parentId: parent === id ? null : parent, createdAt: canonical.get(f.roomId!)?.createdAt,
      updatedAt: f.updatedAt ?? 0 };
  });
  const notes = loadIndex().map(note => ({ ...note, folderId: mapId(note.folderId),
    ...(note.unfiledByFolderDeletion && { unfiledByFolderDeletion: mapId(note.unfiledByFolderDeletion)! }) }));
  const updates = { ...remapFolderJournals(aliases, folders.map(folder => folder.id)), [INDEX_KEY]: JSON.stringify(notes),
    [MIGRATIONS_KEY]: JSON.stringify([...new Set([...migrating].map(id => mapId(id)!))]),
  };
  return { folders: mergeRecords(normalized, [], {}, {}).records, updates };
}

function prepareFolders(folders: Folder[], tombstones: Tombstones) {
  const previous = new Map(readFolders().map((folder) => [folder.id, folder]));
  let changed = false;
  let tombstonesChanged = false;
  for (const folder of folders) {
    const old = previous.get(folder.id);
    previous.delete(folder.id);
    if (!old || old.name !== folder.name || old.parentId !== folder.parentId ||
        old.roomId !== folder.roomId || old.shared !== folder.shared) {
      folder.updatedAt = nextTimestamp(old?.updatedAt ?? 0, tombstones.folders[folder.id] ?? 0);
      changed = true;
      if (Object.hasOwn(tombstones.folders, folder.id)) {
        delete tombstones.folders[folder.id];
        tombstonesChanged = true;
      }
    } else if (old.updatedAt !== undefined) {
      folder.updatedAt = old.updatedAt;
    }
  }
  for (const folder of previous.values()) {
    tombstones.folders[folder.id] = nextTimestamp(folder.updatedAt ?? 0, tombstones.folders[folder.id] ?? 0);
    changed = true;
    tombstonesChanged = true;
  }
  return { changed, tombstonesChanged };
}

function saveFolders(folders: Folder[], rotated?: Folder, collapse = false) {
  const baseline = initializeMetadata();
  const tombstones = readTombstones();
  const { changed, tombstonesChanged } = prepareFolders(folders, tombstones);
  const replacement = rotated && folders.find(folder => folder.id === rotated.id);
  let rotation;
  const transferred: Record<string, string> = {};
  if (replacement?.roomId && rotated?.roomId) {
    const notes = loadIndex().filter(n => n.folderId === rotated.id);
    const previous = indexFolder(rotated, baseline, latestNoteEdits(notes).get(rotated.id) ?? 0, readScopeConfigs().get(rotated.roomId));
    const retained = retainedNotes();
    if (retained.some(item => item.source === rotated.roomId)) {
      transferred[TRANSFERS_KEY] = JSON.stringify(retained.map(item =>
        item.source === rotated.roomId ? { ...item, source: replacement.roomId } : item));
    }
    rotation = { oldRoomId: rotated.roomId, newRoomId: replacement.roomId, at: replacement.updatedAt!, previous };
  }
  const collapsed = collapse ? collapseFolders(folders) : undefined;
  const stored = collapsed?.folders ?? folders;
  commitLocalChange(FOLDERS_KEY, stored, tombstones, tombstonesChanged, changed, {
    ...recordDepartures([], [], readFolders(), folders, tombstones),
    ...collapsed?.updates, ...transferred,
    ...(rotation && { [PENDING_ROTATIONS_KEY]: JSON.stringify([...pendingRotations(), rotation]) }),
  });
  return stored;
}

// Strips common Markdown syntax down to plain text, collapses whitespace, and
// truncates to `maxLength`. Shared by the note-list preview (120 chars) and
// the note-article share excerpt (see shareArticle.ts, 200 chars) so both
// stay visually consistent without duplicating the regex pipeline.
export function markdownToPlainText(markdown: string, maxLength: number): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, " ") // fenced code blocks
    .replace(/`([^`]*)`/g, "$1") // inline code
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1") // images -> alt text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // links -> link text
    .replace(/^#{1,6}\s+/gm, "") // headings
    .replace(/^>\s?/gm, "") // blockquotes
    .replace(/^\s*[-*+]\s+(\[[ xX]\]\s*)?/gm, "") // list markers / checkboxes
    .replace(/\*\*([^*]+)\*\*/g, "$1") // bold
    .replace(/[*_]([^*_]+)[*_]/g, "$1") // italic
    .replace(/^-{3,}$/gm, " "); // horizontal rules
  return plain.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function makePreview(markdown: string): string {
  return markdownToPlainText(markdown, 120);
}

export function listNotes(): NoteMeta[] {
  return loadIndex().sort((a, b) => b.updatedAt - a.updatedAt);
}

export function createNote(id: string, title: string): void {
  restoreNote({ id, title, cid: null, updatedAt: Date.now(), favorite: false, preview: "", folderId: null });
}

export async function saveNote(
  id: string,
  title: string,
  markdown: string,
  expected?: Pick<NoteMeta, "cid" | "title" | "updatedAt">,
  initialFolderId: string | null = null,
): Promise<NoteMeta> {
  await ensureMistNode();
  const data = new TextEncoder().encode(markdown);
  const cid = await storage_add(`${id}.md`, data);

  const index = loadIndex();
  const existingIdx = index.findIndex((n) => n.id === id);
  const current = index[existingIdx];
  if (expected && (!current || current.cid !== expected.cid ||
      current.title !== expected.title || current.updatedAt !== expected.updatedAt)) {
    throw new Error("Note changed during save");
  }
  const meta: NoteMeta = {
    id,
    title,
    cid,
    updatedAt: Date.now(),
    favorite: existingIdx >= 0 ? index[existingIdx].favorite : false,
    folderId: current ? current.folderId : initialFolderId,
    preview: makePreview(markdown),
  };
  if (existingIdx >= 0) {
    index[existingIdx] = meta;
  } else {
    index.push(meta);
  }
  saveIndex(index);
  // Every storage_add above already wrote an immutable, content-addressed
  // blob — recordVersion just keeps a pointer to it so it stays reachable
  // (see noteHistory.ts). Best-effort: a failure here must never break the
  // save itself.
  try {
    recordVersion(id, cid, markdown.length, meta.updatedAt);
  } catch (err) {
    console.warn("mistlib: failed to record version history", err);
  }
  return meta;
}

export async function loadNote(id: string): Promise<string> {
  const index = loadIndex();
  const meta = index.find((n) => n.id === id);
  if (!meta?.cid) return "";

  await ensureMistNode();
  const bytes: Uint8Array = await storage_get(meta.cid);
  return new TextDecoder().decode(bytes);
}

export function deleteNote(id: string) {
  // Deletion must free space before writing metadata, even before migration.
  const before = loadIndex();
  const index = before.filter((n) => n.id !== id);
  const tombstones = readTombstones();
  const { changed, tombstonesChanged } = prepareIndex(index, tombstones, before);
  commitLocalChange(INDEX_KEY, index, tombstones, tombstonesChanged, changed,
    recordDepartures(before, index, [], [], tombstones));
  try {
    clearHistory(id);
  } catch (err) {
    console.warn("mistlib: failed to clear version history", err);
  }
}

// Re-inserts a previously deleted note (used by the undo toast). The blob
// itself was never removed from mistlib's content-addressed store — only
// the local index entry was — so restoring just needs the old metadata back.
export function restoreNote(meta: NoteMeta) {
  const index = loadIndex();
  if (index.some((n) => n.id === meta.id)) return;
  index.push(meta);
  saveIndex(index);
}

export function toggleFavorite(id: string): NoteMeta[] {
  const index = loadIndex();
  const meta = index.find((n) => n.id === id);
  if (meta) meta.favorite = !meta.favorite;
  saveIndex(index);
  return index;
}

// Explicit set rather than toggle — a bulk "favorite these 5 notes" action
// has to drive every note to the *same* state, which repeated toggles can't do
// when the selection is mixed.
export function setNoteFavorite(id: string, favorite: boolean): NoteMeta[] {
  const index = loadIndex();
  const meta = index.find((n) => n.id === id);
  if (meta) meta.favorite = favorite;
  saveIndex(index);
  return index;
}

export function setNoteFolder(id: string, folderId: string | null): NoteMeta[] {
  const index = loadIndex();
  const meta = index.find((n) => n.id === id);
  if (meta) meta.folderId = folderId;
  saveIndex(index);
  return index;
}

export function listFolders(): Folder[] {
  return readFolders().sort((a, b) => a.name.localeCompare(b.name, "ja"));
}

export function createFolder(name: string, parentId: string | null = null): Folder {
  const folders = readFolders();
  const folder: Folder = { id: crypto.randomUUID(), name, parentId, roomId: crypto.randomUUID(), shared: false,
    authorVaultDefault: true, createdAt: Date.now() };
  folders.push(folder);
  saveFolders(folders);
  return folder;
}

export function joinFolder(roomId: string, name: string): Folder {
  if (roomRevoked(roomId)) throw new Error("Folder invite revoked");
  initializeMetadata();
  const folders = migrateFolderRooms();
  const existing = folders.find(f => f.roomId === roomId);
  if (existing) {
    if (!existing.shared) return setFolderRoom(existing.id, roomId).find(f => f.id === existing.id)!;
    return existing;
  }
  // A freshly accepted invite has no authoritative name or revision yet.
  const folder = { id: crypto.randomUUID(), name, parentId: null, roomId, shared: true, createdAt: Date.now(), updatedAt: 0,
    awaitingRoot: true };
  writeStores({ [FOLDERS_KEY]: JSON.stringify([...folders, folder]) });
  notifyNoteChange("local");
  return folder;
}

export function renameFolder(id: string, name: string): Folder[] {
  const folders = readFolders();
  const folder = folders.find((f) => f.id === id);
  if (folder) folder.name = name;
  saveFolders(folders);
  return folders;
}

/** Moves a folder under another one (null = top level). A move into itself or
 * its own descendant is ignored. See folderTree.ts for the sharing rules. */
export function setFolderParent(id: string, parentId: string | null): Folder[] {
  const folders = readFolders();
  const folder = folders.find((f) => f.id === id);
  if (!folder || folder.parentId === parentId) return folders;
  const visited = new Set<string>();
  for (let next = parentId; next !== null && !visited.has(next);) {
    if (next === id) return folders;
    visited.add(next);
    const parent = folders.find((f) => f.id === next);
    if (!parent) return folders;
    next = parent.parentId;
  }
  folder.parentId = parentId;
  return saveFolders(folders);
}

// Passing null revokes the invite by rotating the folder to a fresh scope.
export function setFolderRoom(id: string, roomId: string | null): Folder[] {
  const folders = roomId === null ? migrateFolderRooms() : readFolders();
  const folder = folders.find((f) => f.id === id);
  if (roomId && roomRevoked(roomId)) return folders;
  if (roomId === null && folderRestorePending(folder?.roomId)) return folders;
  const rotated = roomId === null && folder?.roomId ? { ...folder } : undefined;
  if (folder) {
    const linked = !!roomId && folders.some(other => other.id !== id && other.roomId === roomId);
    if (roomId && roomId !== folder.roomId) {
      if (!linked) folder.awaitingRoot = true;
      else delete folder.awaitingRoot;
      delete folder.authorVaultDefault;
    } else if (!roomId) {
      // Detach before publishing the rotation. The parent sends a removal
      // watermark and can never include the replacement room in a child record.
      folder.parentId = null;
      folder.authorVaultDefault = true;
      delete folder.awaitingRoot;
    }
    folder.roomId = roomId ?? crypto.randomUUID();
    folder.shared = roomId !== null;
  }
  return saveFolders(folders, rotated, !!roomId);
}

// Deleting a folder does not delete its notes or subfolders — they're
// reparented to the root so nothing is silently lost.
export function deleteFolder(id: string): { folders: Folder[]; notes: NoteMeta[] } {
  initializeMetadata();
  const beforeFolders = migrateFolderRooms();
  const beforeNotes = loadIndex();
  const removed = beforeFolders.find(folder => folder.id === id);
  if (folderRestorePending(removed?.roomId)) return { folders: beforeFolders, notes: beforeNotes };
  const folders = beforeFolders
    .filter((f) => f.id !== id)
    .map((f) => (f.parentId === id ? { ...f, parentId: null } : f));
  const tombstones = readTombstones();
  const folderChange = prepareFolders(folders, tombstones);
  if (removed) {
    const contentAt = latestNoteEdits(beforeNotes).get(id) ?? 0;
    tombstones.folders[id] = Math.max(tombstones.folders[id], nextTimestamp(contentAt, removed.indexContentAt ?? 0));
  }
  const index = beforeNotes.map(n => n.folderId === id ? unfileDeletedFolderNote(n, tombstones.folders[id]) : n);
  const retired = deletedScopes().filter(scope => scope.roomId !== removed?.roomId);
  const archived = retiredFolders();
  if (removed?.roomId) retired.push({ id, roomId: removed.roomId, at: tombstones.folders[id] });
  if (removed?.roomId) archived.set(removed.roomId, { folder: removed, at: tombstones.folders[id] });
  writeStores({ [FOLDERS_KEY]: JSON.stringify(folders), [INDEX_KEY]: JSON.stringify(index),
    ...(removed?.roomId ? { [DELETIONS_KEY]: JSON.stringify(retired), [RETIRED_KEY]: JSON.stringify([...archived]) } : {}),
    [TOMBSTONES_KEY]: JSON.stringify(tombstones),
    ...recordDepartures(beforeNotes, index, beforeFolders, folders, tombstones) }, true);
  if (folderChange.changed) notifyNoteChange("local");

  return { folders, notes: index };
}

// Re-inserts a previously deleted folder (used by the undo toast). Note
// re-assignment back into it is the caller's responsibility, since this
// module only tracks folders/notes independently.
export function restoreFolder(folder: Folder) {
  const folders = readFolders();
  if (folders.some((f) => f.id === folder.id)) return;
  folders.push(folder);
  saveFolders(folders);
}
