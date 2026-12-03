import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { ensureMistNode } from "./mistNode";
import { listFolders, listNotes, migrateFolderRooms, type Folder, type NoteMeta } from "./mistlib";
import { listVersions, type HistoryEntry } from "./noteHistory";
import { departureKey, folderNoteAdmission, mergeNoteDeparture, readDepartures, recordDepartures } from "./folderDepartures";
import { notifyNoteChange } from "./noteChanges";
import { materializeNote, readVaultNote } from "./vault/adapter";
import { parseState, type VaultNote } from "./vault/checkpoint";
import { emptyTombstones, initializeMetadata, MAX_CLOCK_AHEAD_MS, readTombstones, TOMBSTONES_KEY, validTimestamp } from "./vault/metadata";
import { mergeRecords } from "./vault/merge";
import { extractParts, listParts, partCid, readPart, writePart } from "./vault/parts";
import { receiveDeparture, retainedNotes } from "./vault/transfers";
import { writeStores } from "./vault/storage";
import { folderSurvivesDeletion, latestNoteEdits, refileDeletedFolderNote, unfileDeletedFolderNote } from "./vault/folderDeletion";
import { DELETIONS_KEY, deletedScopes, RETIRED_KEY, retiredFolders, type RetiredFolder } from "./vault/folderLifecycle";
import { readRotations, roomRevoked, validRoom } from "./vault/indexMetadata";
import { suffixedFolderId } from "./folderIdentity";

export { validRoom };
const validId = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= 256;
const validCid = (cid: unknown): cid is string => typeof cid === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(cid);
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const indexKey = "tc-note:index";
const foldersKey = "tc-note:folders";
const historyKey = "tc-note:history";

export async function putBlob(bytes: Uint8Array, name: string): Promise<string> {
  await ensureMistNode();
  return storage_add(name, bytes);
}

export async function getBlob(cid: string): Promise<Uint8Array> {
  if (!validCid(cid)) throw new Error("Invalid record CID");
  await ensureMistNode();
  return storage_get(cid);
}

export type FolderRecord =
  | { kind: "note"; note: VaultNote; parts: Record<string, string> }
  | { kind: "root" | "child"; folder: Folder; provisional?: boolean }
  | { kind: "removeNote" | "removeChild" | "removeRoot"; id: string; at: number; to?: string; backed?: boolean };

export interface RecordEntry {
  key: string;
  at: number;
  fingerprint: string;
  read(): Promise<FolderRecord>;
}

function canonicalNote(note: unknown): VaultNote {
  return parseState({ schema: "tc-note/vault/1", folders: [], notes: [note], tombstones: emptyTombstones() },
    Date.now() + MAX_CLOCK_AHEAD_MS).notes[0];
}

async function readNote(meta: NoteMeta, history: HistoryEntry[]): Promise<VaultNote> {
  const cache = new Map<string, Promise<string>>();
  function body(cid: string) {
    const existing = cache.get(cid);
    if (existing) return existing;
    const content = getBlob(cid).then(bytes => extractParts(decoder.decode(bytes)));
    cache.set(cid, content);
    return content;
  }
  return canonicalNote(await readVaultNote(meta, history, body));
}

function noteParts(note: VaultNote) {
  return listParts({ schema: "tc-note/vault/1", folders: [], notes: [note], tombstones: emptyTombstones() });
}

function folderRecord(f: Folder) {
  return { id: f.id, name: f.name, parentId: f.parentId, roomId: f.roomId, shared: !!f.shared, updatedAt: f.updatedAt!,
    ...(f.createdAt !== undefined && { createdAt: f.createdAt }) };
}

// Body I/O is lazy: a change to one note does not read every markdown blob in the folder.
export function folderEntries(root: Folder): RecordEntry[] {
  const entries: RecordEntry[] = [];
  const add = (key: string, at: number, item: FolderRecord) =>
    entries.push({ key, at, fingerprint: JSON.stringify(item), read: async () => item });
  const departed = readDepartures(root.id);
  const folders = listFolders();
  if (!folders.some(f => f.id === root.id && f.roomId === root.roomId)) {
    const retired = retiredFolders().get(root.roomId!);
    if (retired) add("root", retired.at, { kind: "removeRoot", id: root.id, at: retired.at });
    return entries;
  }
  for (const f of folders) {
    const self = f.id === root.id;
    if (!self && f.parentId !== root.id) continue;
    const provisional = self && f.awaitingRoot;
    add(self ? "root" : "f:" + f.id, provisional ? 0 : f.updatedAt!,
      { kind: self ? "root" : "child", folder: folderRecord(f), ...(provisional && { provisional: true }) });
    delete departed.folders[f.id];
  }
  const histories = historyMap();
  for (const n of listNotes()) {
    if (n.folderId !== root.id) continue;
    const history = histories[n.id] ?? [];
    const at = Math.max(n.updatedAt, ...history.map(v => v.at));
    entries.push({ key: "n:" + n.id, at, fingerprint: JSON.stringify([n, history]), read: async () => {
      const note = await readNote(n, history);
      const parts = Object.fromEntries(noteParts(note).map(({ id }) => [id, partCid(id)!]));
      return { kind: "note", note, parts };
    } });
    delete departed.notes[n.id];
  }
  const held = new Set(retainedNotes().filter(item => item.source === root.roomId).map(item => item.note.id));
  for (const [id, at] of Object.entries(departed.notes)) {
    const backed = departed.backed[id] === at ? true : held.has(id) || departed.pendingBackup[id] === at ? false : undefined;
    add("n:" + id, at, { kind: "removeNote", id, at, to: departed.targets[id], backed });
  }
  for (const [id, at] of Object.entries(departed.folders)) add("f:" + id, at, { kind: "removeChild", id, at });
  return entries;
}

function rootFor(room: string) { return listFolders().find(f => f.roomId === room); }

function commit(values: Record<string, string>) {
  if (Object.entries(values).every(([key, value]) => localStorage.getItem(key) === value)) return;
  writeStores(values);
  notifyNoteChange("sync");
}

function historyMap(): Record<string, HistoryEntry[]> {
  return Object.assign(Object.create(null), JSON.parse(localStorage.getItem(historyKey) ?? "{}"));
}

function noteRevision(id: string, scope: string) {
  const meta = listNotes().find(n => n.id === id);
  const history = listVersions(id);
  const removed = Math.max(readTombstones().notes[id] ?? -1, readDepartures(scope).notes[id] ?? -1);
  return { meta, history, removed, fingerprint: JSON.stringify([meta, history, removed]) };
}

async function applyNote(room: string, root: Folder, item: Extract<FolderRecord, { kind: "note" }>, retired?: RetiredFolder) {
  if (!item.note || !validId(item.note.folderId) || !item.parts || typeof item.parts !== "object" || Array.isArray(item.parts)) return;
  const incoming = canonicalNote({ ...item.note, folderId: root.id });
  if (retired && !folderSurvivesDeletion(root.updatedAt ?? 0, incoming.updatedAt, retired.at)) return;
  const before = noteRevision(incoming.id, root.id);
  // A destination record can arrive before the old room's move. Once that
  // room retires the old membership the next digest asks for the record again.
  if (folderNoteAdmission(before.meta, root.id, incoming, readDepartures(root.id)) !== "merge") return;
  if (before.removed >= incoming.updatedAt || (before.meta && before.meta.updatedAt > incoming.updatedAt)) return;
  if (before.meta) {
    const local = await readNote(before.meta, before.history);
    const winner = mergeRecords([local], [incoming], {}, {}).records[0];
    if (winner === local) return;
  }
  for (const { id, size } of noteParts(incoming)) {
    if (await readPart(id).catch(() => null)) continue;
    const bytes = await getBlob(item.parts[id]);
    if (bytes.byteLength !== size) throw new Error("Wrong attachment size");
    await writePart(id, bytes);
  }
  const cache = new Map<string, Promise<string>>();
  const stored = await materializeNote(incoming, (name, markdown) => {
    const old = cache.get(markdown);
    if (old) return old;
    const result = putBlob(encoder.encode(markdown), name);
    cache.set(markdown, result);
    return result;
  });
  const current = rootFor(room);
  if (!stored || (retired ? current || retiredFolders().get(room)?.at !== retired.at : current?.id !== root.id) ||
      noteRevision(incoming.id, root.id).fingerprint !== before.fingerprint) return;
  const history = historyMap();
  if (stored.history.length) history[incoming.id] = stored.history;
  else delete history[incoming.id];
  const deleted = readTombstones();
  delete deleted.notes[incoming.id];
  const notes = listNotes();
  const next = [...notes.filter(n => n.id !== incoming.id), stored.meta];
  const revive = retired ? reviveFolder(room, root, next, deleted) : {};
  commit({ ...recordDepartures(notes, next, [], [], deleted), ...revive, [indexKey]: JSON.stringify(next),
    [historyKey]: JSON.stringify(history), [TOMBSTONES_KEY]: JSON.stringify(deleted) });
}

function applyFolder(root: Folder, item: Extract<FolderRecord, { folder: Folder }>, retired?: RetiredFolder) {
  const f = item.folder;
  if (!f || !validId(f.id) || !validRoom(f.roomId) || typeof f.shared !== "boolean" ||
      typeof f.name !== "string" || f.name.length > 4096 || !validTimestamp(f.updatedAt) ||
      (f.createdAt !== undefined && !validTimestamp(f.createdAt)) || (f.parentId !== null && !validId(f.parentId))) return;
  if (readRotations().some(rotation => rotation.oldRoomId === f.roomId)) return;
  const self = item.kind === "root";
  if (self ? f.roomId !== root.roomId : (f.roomId === root.roomId || f.id === root.id)) return;
  const folders = listFolders();
  if (retired) {
    if (!self || item.provisional || !folderSurvivesDeletion(f.updatedAt, 0, retired.at)) return;
    const notes = listNotes();
    const deleted = readTombstones();
    commit({ ...reviveFolder(root.roomId!, { ...folderRecord(f), id: root.id, parentId: root.parentId }, notes, deleted),
      [indexKey]: JSON.stringify(notes), [TOMBSTONES_KEY]: JSON.stringify(deleted) });
    return;
  }
  if (self && item.provisional && !root.awaitingRoot) return;
  if (self && root.awaitingRoot) {
    // Adopt the durable identity from the invite. Records can arrive in any order.
    const winner = item.provisional && root.id <= f.id ? root : f;
    const collision = folders.some(other => other.id === winner.id && other.id !== root.id);
    const id = collision ? root.id : winner.id;
    const canonical = folderRecord({ ...winner, id, parentId: root.parentId });
    const nextFolders = folders.map(other => other.id === root.id ? canonical
      : other.parentId === root.id ? { ...other, parentId: id } : other);
    const notes = listNotes().map(n => n.folderId === root.id ? { ...n, folderId: id } : n);
    const oldKey = departureKey(root.id);
    const journal = localStorage.getItem(oldKey);
    writeStores({ [foldersKey]: JSON.stringify(nextFolders), [indexKey]: JSON.stringify(notes),
      ...(journal && id !== root.id ? { [oldKey]: null, [departureKey(id)]: journal } : {}) });
    notifyNoteChange("sync");
    return;
  }
  const byRoom = folders.find(other => other.roomId === f.roomId);
  const local = self ? root : byRoom;
  if (!self && local && local.parentId !== root.id && !(byRoom && local.parentId === null)) return;
  const used = new Set(folders.map(other => other.id));
  const id = local?.id ?? (used.has(f.id) ? suffixedFolderId(f.id, f.roomId!, used) : f.id);
  if (!self) {
    const visited = new Set<string>();
    for (let p: Folder | undefined = root; p; p = folders.find(other => other.id === p!.parentId)) {
      if (p.id === id || visited.has(p.id)) return;
      visited.add(p.id);
    }
  }
  const parentId = self ? root.parentId : root.id;
  const incoming = folderRecord({ ...f, parentId, id });
  const departed = readDepartures(root.id);
  const deleted = readTombstones();
  const winner = mergeRecords(local ? [folderRecord(local)] : [], [incoming], deleted.folders,
    self ? {} : departed.folders).records[0];
  if (!winner) return;
  const next = { ...winner, parentId };
  if (local && JSON.stringify(folderRecord(local)) === JSON.stringify(next)) return;
  delete deleted.folders[id];
  const stored = { ...next, ...(local?.roomId === next.roomId && local?.authorVaultDefault && { authorVaultDefault: true }),
    ...(local?.createdAt !== undefined && { createdAt: local.createdAt }),
    ...(local?.indexContentAt && { indexContentAt: local.indexContentAt }) };
  commit({ [foldersKey]: JSON.stringify([...folders.filter(other => other.id !== id), stored]),
    [TOMBSTONES_KEY]: JSON.stringify(deleted) });
}

function reviveFolder(room: string, root: Folder, notes: NoteMeta[], deleted: ReturnType<typeof readTombstones>) {
  const archive = retiredFolders();
  archive.delete(room);
  const journal = readDepartures(root.id);
  for (const [i, note] of notes.entries()) {
    if (note.unfiledByFolderDeletion === root.id) notes[i] = refileDeletedFolderNote(note, root.id);
    if (notes[i].folderId === root.id) {
      delete journal.notes[note.id];
      delete journal.targets[note.id];
    }
  }
  delete deleted.folders[root.id];
  return { [foldersKey]: JSON.stringify([...listFolders(), root]), [RETIRED_KEY]: JSON.stringify([...archive]),
    [DELETIONS_KEY]: JSON.stringify(deletedScopes().filter(scope => scope.roomId !== room)),
    [departureKey(root.id)]: JSON.stringify(journal) };
}

// Returns true when another room may now supply a formerly conflicting note.
export async function applyFolderRecord(room: string, item: FolderRecord): Promise<boolean> {
  if (roomRevoked(room)) return false;
  const live = rootFor(room);
  const retired = live ? undefined : retiredFolders().get(room);
  const root = live ?? retired?.folder;
  if (!root || !item || typeof item !== "object") return false;
  if (item.kind === "note") { await applyNote(room, root, item, retired); return false; }
  if (item.kind === "root" || item.kind === "child") { applyFolder(root, item, retired); return false; }
  if (!("at" in item) || !validTimestamp(item.at) || !validId(item.id)) return false;
  const departed = readDepartures(root.id);
  const deleted = readTombstones();
  if (item.kind === "removeNote") {
    const old = listNotes().find(n => n.id === item.id);
    if ((item.backed !== undefined && typeof item.backed !== "boolean") ||
        (item.to !== undefined && (!validId(item.to) || item.to === root.id))) return false;
    const values: Record<string, string> = {};
    let authorized = false;
    const revision = old ? Math.max(old.updatedAt, ...listVersions(old.id).map(v => v.at)) : 0;
    const remove = mergeNoteDeparture(departed, item.id, item.at, item.to, old?.folderId === root.id, revision, deleted, to => {
      const destination = readDepartures(to);
      if (!destination.members[item.id]) {
        destination.members[item.id] = true;
        values[departureKey(to)] = JSON.stringify(destination);
        authorized = true;
      }
    });
    const currentMove = departed.notes[item.id] === item.at && departed.targets[item.id] === item.to;
    if (currentMove && (typeof item.backed === "boolean" || item.to !== undefined)) {
      if (item.backed) {
        departed.backed[item.id] = item.at;
        delete departed.pendingBackup[item.id];
      } else if (departed.backed[item.id] !== item.at) {
        departed.pendingBackup[item.id] = item.at;
      }
      Object.assign(values, receiveDeparture(room, item.id, item.at, item.to ?? null, departed.backed[item.id] === item.at,
        remove ? old : undefined));
    }
    values[departureKey(root.id)] = JSON.stringify(departed);
    if (old && remove) {
      const history = historyMap();
      delete history[old.id];
      values[indexKey] = JSON.stringify(listNotes().filter(n => n.id !== old.id));
      values[historyKey] = JSON.stringify(history);
      values[TOMBSTONES_KEY] = JSON.stringify(deleted);
    }
    commit(values);
    return authorized || !!values[indexKey];
  }
  if (item.kind !== "removeChild" && item.kind !== "removeRoot") return false;
  const folders = listFolders();
  const id = item.kind === "removeRoot" ? root.id : item.id;
  const old = folders.find(f => f.id === id);
  if (item.kind === "removeChild" && (departed.folders[id] ?? -1) >= item.at) return false;
  const values: Record<string, string> = {};
  if (item.kind === "removeChild") {
    departed.folders[id] = item.at;
    values[departureKey(root.id)] = JSON.stringify(departed);
    if (old?.parentId === root.id && (old.updatedAt ?? 0) <= item.at) {
      values[foldersKey] = JSON.stringify(folders.map(f => f.id === id ? { ...f, parentId: null, updatedAt: item.at } : f));
    }
    commit(values);
    return false;
  }
  if (retired && item.at > retired.at) {
    const archive = retiredFolders();
    archive.set(room, { ...retired, at: item.at });
    deleted.folders[id] = Math.max(deleted.folders[id] ?? 0, item.at);
    commit({ [RETIRED_KEY]: JSON.stringify([...archive]), [TOMBSTONES_KEY]: JSON.stringify(deleted),
      [DELETIONS_KEY]: JSON.stringify(deletedScopes().map(scope => scope.roomId === room ? { ...scope, at: item.at } : scope)) });
    return false;
  }
  if (old) {
    const notes = listNotes();
    const contentAt = Math.max(old.indexContentAt ?? 0, latestNoteEdits(notes).get(id) ?? 0);
    if (folderSurvivesDeletion(old.updatedAt ?? 0, contentAt, item.at)) return false;
    const nextNotes = notes.map(n => n.folderId === id ? unfileDeletedFolderNote(n, item.at) : n);
    const nextFolders = folders.filter(f => f.id !== id).map(f => f.parentId === id
      ? { ...f, parentId: null, updatedAt: Math.max((f.updatedAt ?? 0) + 1, item.at) } : f);
    deleted.folders[id] = Math.max(deleted.folders[id] ?? 0, item.at);
    const archived = retiredFolders();
    archived.set(room, { folder: old, at: item.at });
    Object.assign(values, recordDepartures(notes, nextNotes, folders, nextFolders, deleted), {
      [indexKey]: JSON.stringify(nextNotes), [foldersKey]: JSON.stringify(nextFolders), [TOMBSTONES_KEY]: JSON.stringify(deleted),
      [RETIRED_KEY]: JSON.stringify([...archived]),
    });
  }
  commit(values);
  return false;
}

export function syncFolders() {
  initializeMetadata();
  return migrateFolderRooms();
}
