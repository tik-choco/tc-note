import { browserStorage, loadAppState, subscribeSettings } from "@tik-choco/mistvault";
import { acknowledgeCheckpoint, checkpointLocations, LOCATIONS_KEY, offeredIndex, publishedFolder, retainedNotes, TRANSFERS_KEY } from "./transfers";
import { departureKey, folderNoteAdmission, mergeNoteDeparture, parseDepartures, readDepartures, recordDepartures, UNFILED_DEPARTURES } from "../folderDepartures";
import { APP_SETTINGS_KEY, readAppSettingsRevision } from "../appSettings";
import { mergeRecords } from "./merge";
import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { ensureMistNode } from "../mistNode";
import { markdownToPlainText, migrateFolderRooms, type Folder, type NoteMeta } from "../mistlib";
import { notifyNoteChange, subscribeNoteChanges } from "../noteChanges";
import { emptyTombstones, initializeMetadata, MAX_CLOCK_AHEAD_MS, readTombstones, TOMBSTONES_KEY,
  TOMBSTONE_RETENTION_MS, type Tombstones } from "./metadata";
import { extractParts, hydrateParts, listParts, readPart, writePart } from "./parts";
import { writeStores } from "./storage";
import { DELETIONS_KEY, deletedScopes, folderPendingKey, INDEX_PENDING_FOLDERS_KEY, INDEX_PENDING_KEY, MIGRATIONS_KEY, migratingFolders,
  RETIRED_KEY, retiredFolders, type DeletedScope } from "./folderLifecycle";
import { INDEX_SCHEMA, LEGACY_SCHEMA, SCOPE_SCHEMA, MAX_RECORDS, MAX_TEXT, MAX_TOTAL, MAX_VERSIONS,
  id, mergeSettings, mergeStates, object, parseState, rebaseScope, rebaseScopeChildren, string, timestamp,
  type VaultFolder, type VaultNote, type VaultState, type VaultVersion } from "./checkpoint";
import type { VaultAdapter } from "./types";
import { remapFolderJournals, suffixedFolderId } from "../folderIdentity";
import { folderSurvivesDeletion, latestNoteEdits, refileDeletedFolderNote, unfileDeletedFolderNote } from "./folderDeletion";
import { CONFIGS_KEY, indexFolder, inviteHint, newerConfig, confirmedRotations, pendingRotations, PENDING_ROTATIONS_KEY, publicationRooms,
  readRotations, readScopeConfigs, ROTATIONS_KEY, rotationTargets, roomRevoked, indexConfig, type MigrationNote } from "./indexMetadata";

export type { VaultNote, VaultState } from "./checkpoint";

const INDEX_KEY = "tc-note:index";
const FOLDERS_KEY = "tc-note:folders";
const HISTORY_KEY = "tc-note:history";
const STORE_KEYS = [INDEX_KEY, FOLDERS_KEY, HISTORY_KEY, TOMBSTONES_KEY, APP_SETTINGS_KEY, MIGRATIONS_KEY, CONFIGS_KEY, ROTATIONS_KEY, PENDING_ROTATIONS_KEY, LOCATIONS_KEY, TRANSFERS_KEY] as const;
type StoredVersion = { cid: string; at: number; chars: number };
type RawStores = Record<(typeof STORE_KEYS)[number], string | null>;
interface Captured {
  state: VaultState;
  raw: RawStores;
  index: NoteMeta[];
  folders: Folder[];
  history: Record<string, StoredVersion[]>;
  content: Map<string, string>;
}

function readRaw(): RawStores {
  return Object.fromEntries(STORE_KEYS.map((key) => [key, localStorage.getItem(key)])) as RawStores;
}

function sameRaw(a: RawStores, b: RawStores): boolean {
  return STORE_KEYS.every((key) => a[key] === b[key]);
}

function storedArray<T>(raw: string | null): T[] {
  if (raw === null) return [];
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) throw new Error("Invalid note store");
  return value as T[];
}

function storedHistory(raw: string | null): Record<string, StoredVersion[]> {
  if (raw === null) return Object.create(null);
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid note history");
  return Object.assign(Object.create(null), value) as Record<string, StoredVersion[]>;
}

function folderRevision(folder: Folder, baseline: number, legacy: boolean): VaultFolder {
  return { id: folder.id, name: folder.name, parentId: folder.parentId ?? null,
    ...(!legacy ? { roomId: folder.roomId!, shared: !!folder.shared,
      ...(folder.createdAt !== undefined && { createdAt: folder.createdAt }) } : {}),
    updatedAt: folder.updatedAt ?? baseline };
}

/** How long to wait for a stored body whose content the checkpoint also holds. */
const BODY_WAIT_MS = 3000;
/** The wait once a body has proved missing: the others were probably lost with it. */
const BODY_RETRY_WAIT_MS = 250;

class BodyUnavailable extends Error {}

/** The checkpoint's copy of a note, unless this device holds a later revision. */
function checkpointCopy(meta: NoteMeta, versions: StoredVersion[], remote: VaultState | undefined): VaultNote | undefined {
  const revision = Math.max(meta.updatedAt, ...versions.map(version => version?.at));
  return remote?.notes.find(note => note.id === meta.id && note.folderId === (meta.folderId ?? null) && note.updatedAt >= revision);
}

export async function readVaultNote(meta: NoteMeta, versions: StoredVersion[], read: (cid: string) => Promise<string>): Promise<VaultNote> {
  const history: VaultVersion[] = [];
  for (const version of versions) {
    if (!version || typeof version.cid !== "string" || !version.cid) throw new Error("Invalid note version");
    history.push({ at: timestamp(version.at), markdown: await read(version.cid) });
  }
  return { id: meta.id, title: meta.title, markdown: meta.cid ? await read(meta.cid) : "",
    folderId: meta.folderId ?? null, favorite: meta.favorite ?? false,
    ...(meta.membershipAt !== undefined && { membershipAt: meta.membershipAt }),
    updatedAt: Math.max(timestamp(meta.updatedAt), ...history.map(version => version.at)), history, encoding: "parts-v1" };
}

/** Reads a body, giving up when it is missing: mistlib may ask connected peers for long. */
async function storedBody(cid: string, wait: number): Promise<Uint8Array> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      storage_get(cid),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out")), wait); }),
    ]);
  } catch (error) {
    throw new BodyUnavailable(String(error));
  } finally {
    clearTimeout(timer);
  }
}

async function capture(schema: VaultState["schema"], room?: string, recovery: string[] = [], removed?: Folder, publish = false, remote?: VaultState): Promise<Captured> {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (room && roomRevoked(room)) throw new Error("Folder invite revoked");
    const baseline = initializeMetadata();
    migrateFolderRooms();
    const raw = readRaw();
    const index = storedArray<NoteMeta>(raw[INDEX_KEY]);
    const folders = storedArray<Folder>(raw[FOLDERS_KEY]);
    const history = storedHistory(raw[HISTORY_KEY]);
    const tombstones = readTombstones();
    const scoped = schema === SCOPE_SCHEMA;
    const legacy = schema === LEGACY_SCHEMA;
    const root = scoped ? folders.find(folder => folder.roomId === room) ?? removed : undefined;
    if (scoped && !root) throw new Error("Folder vault is no longer active");
    const destination = root?.id ?? null;
    const migrating = new Set(schema === INDEX_SCHEMA ? [...migratingFolders(), ...recovery] : []);
    const pending = schema === INDEX_SCHEMA ? pendingRotations() : [];
    const published = publicationRooms(pending);
    const previous = new Map(pending.map(r => [r.oldRoomId, r]));
    const frozenMigrations = new Map<string, MigrationNote[]>();
    for (const folder of folders) {
      const source = published.get(folder.roomId!);
      if (!source) continue;
      const legacyNotes = previous.get(source)?.legacyMigration;
      if (legacyNotes) {
        migrating.add(folder.id);
        frozenMigrations.set(folder.id, legacyNotes);
      } else migrating.delete(folder.id);
    }
    const held = publish ? retainedNotes().filter(item => item.source === (room ?? null)) : [];
    const departures = readDepartures(destination);
    let includedFolders = folders;
    if (root) {
      includedFolders = folders.filter(folder => folder.id === root.id || folder.parentId === root.id);
      tombstones.notes = departures.notes;
      tombstones.folders = departures.folders;
      if (root === removed) {
        includedFolders.push(root);
        if (!held.length) tombstones.folders[root.id] = root.updatedAt!;
      }
    } else if (!legacy) {
      for (const folder of folders) {
        if (migrating.has(folder.id) && !frozenMigrations.has(folder.id)) continue;
        for (const [id, at] of Object.entries(readDepartures(folder.id).notes)) {
          if ((tombstones.notes[id] ?? Infinity) <= at) delete tombstones.notes[id];
        }
      }
      for (const [id, at] of Object.entries(departures.notes)) tombstones.notes[id] = Math.max(at, tombstones.notes[id] ?? -1);
    }
    if (index.length > MAX_RECORDS || folders.length > MAX_RECORDS) throw new Error("Note store is too large");
    const notes: VaultNote[] = [];
    let nodeReady = false;
    let contentSize = 0;
    let bodyWait = BODY_WAIT_MS;
    let versionCount = 0;
    const content = new Map<string, string>();
    const extracted = new Map<string, string>();
    const read = async (cid: string, wait?: number): Promise<string> => {
      const cached = extracted.get(cid);
      if (cached !== undefined) {
        contentSize += cached.length;
        if (contentSize > MAX_TOTAL) throw new Error("Note store is too large");
        return cached;
      }
      if (!nodeReady) { await ensureMistNode(); nodeReady = true; }
      const bytes = wait === undefined ? await storage_get(cid) : await storedBody(cid, wait);
      const text = new TextDecoder().decode(bytes);
      const compact = await extractParts(text);
      if (compact.length > MAX_TEXT) throw new Error("Note is too large");
      content.set(cid, text);
      contentSize += compact.length;
      if (contentSize > MAX_TOTAL) throw new Error("Note store is too large");
      extracted.set(cid, compact);
      return compact;
    };
    const appendNote = async (meta: NoteMeta, versions: StoredVersion[]) => {
      if (!Array.isArray(versions) || versions.length > 100) throw new Error("Invalid note history");
      versionCount += versions.length;
      if (versionCount > MAX_VERSIONS) throw new Error("Too many note versions");
      // Bodies can be lost while the index survives. Restoring must still work
      // then, so a body the checkpoint also holds is taken from there. Without
      // such a copy this fails: saving would drop the note from the backup.
      const copy = checkpointCopy(meta, versions, remote);
      const sizeBefore = contentSize;
      const note = await readVaultNote(meta, versions, cid => read(cid, copy && bodyWait)).catch((error: unknown) => {
        if (!copy || !(error instanceof BodyUnavailable)) throw error;
        contentSize = sizeBefore;
        bodyWait = BODY_RETRY_WAIT_MS;
        return copy;
      });
      notes.push(!scoped && !legacy && note.folderId === null && meta.unfiledByFolderDeletion
        ? { ...note, unfiledByFolderDeletion: meta.unfiledByFolderDeletion } : note);
    };
    for (const meta of index) {
      if (!meta || typeof meta !== "object" || (meta.cid !== null && typeof meta.cid !== "string")) {
        throw new Error("Invalid note index");
      }
      if (!legacy && (meta.folderId ?? null) !== destination && !migrating.has(meta.folderId!)) continue;
      if (!frozenMigrations.has(meta.folderId!)) await appendNote(meta, Object.hasOwn(history, meta.id) ? history[meta.id] : []);
    }
    if (frozenMigrations.size) {
      const included = new Set(notes.map(n => n.id));
      for (const refs of frozenMigrations.values()) {
        for (const { note, history } of refs) {
          if (included.has(note.id)) continue;
          await appendNote(note, history);
          included.add(note.id);
        }
      }
    }
    const included = new Set(notes.map(n => n.id));
    for (const { note, history: versions } of held) {
      if (included.has(note.id)) continue;
      if (!room && note.folderId) migrating.add(note.folderId);
      await appendNote({ ...note, folderId: root?.id ?? note.folderId }, versions);
      delete tombstones.notes[note.id];
      included.add(note.id);
    }
    if (root && publish) {
      // A newly elected source writer can learn the move before it sees the
      // body. Carry the provider's original record until the destination saves.
      for (const note of remote?.notes ?? []) {
        if (included.has(note.id) || departures.pendingBackup[note.id] !== departures.notes[note.id] ||
            !Object.hasOwn(departures.pendingBackup, note.id)) continue;
        notes.push({ ...note, folderId: root.id });
        delete tombstones.notes[note.id];
      }
    }
    const edits = !scoped && !legacy ? latestNoteEdits(index) : new Map<string, number>();
    const configs = !scoped && !legacy ? readScopeConfigs() : new Map();
    const rotations = !scoped && !legacy ? confirmedRotations() : [];
    const locations = checkpointLocations();
    const state = parseState({ schema, notes, folders: includedFolders.map(folder => {
      if (scoped || legacy) return folderRevision(folder, baseline, legacy);
      const source = published.get(folder.roomId!);
      const frozen = source && previous.get(source)?.previous;
      if (frozen) return publish ? publishedFolder(frozen, locations, migrating.has(folder.id)) : frozen;
      const indexRecord = source ? { ...folder, roomId: source, shared: true } : folder;
      const meta = indexFolder(indexRecord, baseline, edits.get(folder.id) ?? 0, configs.get(indexRecord.roomId!));
      return publish ? publishedFolder(meta, locations, migrating.has(folder.id)) : meta;
    }).filter(f => f !== undefined),
      tombstones, ...(root ? { rootId: root.id, provisional: !!root.awaitingRoot, moves: Object.fromEntries(Object.entries(departures.targets)
        .filter(([id, to]) => Object.hasOwn(tombstones.notes, id) && to !== root.id)) }
        : legacy ? {} : { settings: readAppSettingsRevision(), migrationFolders: [...migrating], ...(rotations.length && { rotations }) }) });
    if (sameRaw(raw, readRaw())) return { state, raw, index, folders, history, content };
  }
  throw new Error("Notes changed while reading vault state");
}

function pruneStoredTombstones(current: Captured): void {
  if (!sameRaw(current.raw, readRaw())) return;
  const tombstones = readTombstones();
  const scope = current.state.rootId;
  const key = scope ? departureKey(scope) : UNFILED_DEPARTURES;
  const journal = readDepartures(scope ?? null);
  const values: Record<string, string> = {};
  for (const kind of ["notes", "folders"] as const) {
    for (const [id, at] of Object.entries(current.state.tombstones[kind])) {
      if (at >= Date.now() - TOMBSTONE_RETENTION_MS || (kind === "notes" && journal.pendingBackup[id] === at)) continue;
      delete current.state.tombstones[kind][id];
      if (tombstones[kind][id] === at) delete tombstones[kind][id];
      if (journal[kind][id] === at) delete journal[kind][id];
      if (kind === "notes") {
        delete journal.targets[id];
        delete journal.backed[id];
        delete journal.pendingBackup[id];
        if (current.state.moves) delete current.state.moves[id];
      }
    }
  }
  if (current.raw[TOMBSTONES_KEY] !== null) Object.assign(values, { [TOMBSTONES_KEY]: JSON.stringify(tombstones) });
  if (localStorage.getItem(key) !== null) Object.assign(values, { [key]: JSON.stringify(journal) });
  writeStores(values);
  current.raw = readRaw();
}

function fingerprint(record: unknown, deleted: number | undefined, history?: StoredVersion[]): string {
  return JSON.stringify([record, deleted, history]);
}

interface Revisions { notes: Record<string, string>; folders: Record<string, string>; settings?: string | null }
interface PendingApply { value: VaultState; expected: Revisions }

function revisions(current: Captured): Revisions {
  const deleted = current.raw[TOMBSTONES_KEY] === null ? emptyTombstones()
    : JSON.parse(current.raw[TOMBSTONES_KEY]!) as Tombstones;
  const result: Revisions = { notes: Object.create(null), folders: Object.create(null), settings: current.raw[APP_SETTINGS_KEY] };
  for (const kind of ["notes", "folders"] as const) {
    const records = new Map((kind === "notes" ? current.index : current.folders).map((record) => [record.id, record]));
    for (const id of new Set([...records.keys(), ...Object.keys(deleted[kind])])) {
      result[kind][id] = fingerprint(records.get(id), deleted[kind][id], kind === "notes" ? current.history[id] : undefined);
    }
  }
  return result;
}

function pendingState(pending: PendingApply, current: Captured): VaultState {
  const latest = revisions(current);
  return { ...pending.value, notes: pending.value.notes.filter((note) =>
    (latest.notes[note.id] ?? fingerprint(undefined, undefined)) ===
    (pending.expected.notes[note.id] ?? fingerprint(undefined, undefined))) };
}

async function readPending(pendingKey: string): Promise<PendingApply | null> {
  const cid = localStorage.getItem(pendingKey);
  if (!cid) return null;
  await ensureMistNode();
  const raw = object(JSON.parse(new TextDecoder().decode(await storage_get(cid))), ["value", "expected"]);
  const expected = object(raw.expected, ["notes", "folders"]);
  const checked: Revisions = { notes: Object.create(null), folders: Object.create(null) };
  for (const kind of ["notes", "folders"] as const) {
    if (!expected[kind] || typeof expected[kind] !== "object" || Array.isArray(expected[kind])) {
      throw new Error("Invalid pending note revisions");
    }
    for (const [key, value] of Object.entries(expected[kind])) checked[kind][id(key)] = string(value, MAX_TEXT);
  }
  return { value: parseState(raw.value), expected: checked };
}

export async function materializeNote(note: VaultNote, put: (name: string, markdown: string) => Promise<string>) {
  const markdown = note.encoding ? await hydrateParts(note.markdown) : note.markdown;
  const versions = await Promise.all(note.history.map(async (version) => ({ ...version,
    markdown: note.encoding ? await hydrateParts(version.markdown) : version.markdown })));
  if (markdown === null || versions.some((v) => v.markdown === null)) return null;
  const cid = await put(`${note.id}.md`, markdown);
  const meta: NoteMeta = { id: note.id, title: note.title, cid, updatedAt: note.updatedAt,
    favorite: note.favorite, folderId: note.folderId, preview: markdownToPlainText(markdown, 120),
    ...(note.membershipAt !== undefined && { membershipAt: note.membershipAt }),
    ...(note.unfiledByFolderDeletion && { unfiledByFolderDeletion: note.unfiledByFolderDeletion }) };
  const history: StoredVersion[] = [];
  for (const version of versions) {
    history.push({ cid: await put(`${note.id}.md`, version.markdown!),
      at: version.at, chars: version.markdown!.length });
  }
  return { meta, history };
}

async function applyState(incoming: VaultState, pendingKey: string, room?: string, expected?: Revisions,
  staged?: PendingApply, deferMoves?: (moves: Map<string, string>) => void, deletion?: DeletedScope, remote?: VaultState): Promise<PendingApply | null> {
  const archivedRoot = room ? retiredFolders().get(room)?.folder : undefined;
  const removed: Folder | undefined = deletion && { name: "", parentId: null, ...archivedRoot,
    id: deletion.id, roomId: deletion.roomId, updatedAt: deletion.at };
  const current = await capture(incoming.schema, room, incoming.migrationFolders, removed, false, remote);
  expected ??= revisions(current);
  const source = room ? current.folders.find(folder => folder.roomId === room) ?? removed : undefined;
  if (source && !source.awaitingRoot) incoming = rebaseScope(incoming, source.id);
  if (source) {
    const byRoom = new Map(current.folders.filter(f => !f.awaitingRoot).map(f => [f.roomId!, f.id]));
    const used = new Set(current.folders.map(f => f.id));
    for (const child of incoming.folders) {
      if (child.id === incoming.rootId || byRoom.has(child.roomId!)) continue;
      if (used.has(child.id) && !current.folders.some(f => f.id === child.id && f.roomId === child.roomId)) {
        const id = suffixedFolderId(child.id, child.roomId!, used);
        byRoom.set(child.roomId!, id);
        used.add(id);
      }
    }
    incoming = rebaseScopeChildren(incoming, byRoom);
  }
  const next = mergeStates(current.state, incoming);
  const scoped = next.schema === SCOPE_SCHEMA;
  const rotations = rotationTargets(next.schema === INDEX_SCHEMA ? next.rotations ?? [] : readRotations());
  const localRotations = pendingRotations();
  const unpublished = publicationRooms(localRotations.filter(edge => !rotations.has(edge.oldRoomId)));
  const byRoom = new Map(next.folders.filter(folder => folder.roomId).map(folder => [folder.roomId, folder.id]));
  const indexAliases = new Map<string, string>();
  if (next.schema === INDEX_SCHEMA) {
    for (const folder of current.folders) {
      const published = unpublished.get(folder.roomId!) ?? folder.roomId!;
      const id = byRoom.get(rotations.get(published) ?? published);
      if (id && id !== folder.id) indexAliases.set(folder.id, id);
    }
  }
  const cids = new Map(Array.from(current.content, ([cid, text]) => [text, cid]));
  let nodeReady = false;
  const put = async (name: string, markdown: string): Promise<string> => {
    const existing = cids.get(markdown);
    if (existing) return existing;
    if (!nodeReady) { await ensureMistNode(); nodeReady = true; }
    const cid = await storage_add(name, new TextEncoder().encode(markdown));
    cids.set(markdown, cid);
    return cid;
  };
  const index: NoteMeta[] = [];
  const history: Record<string, StoredVersion[]> = Object.create(null);
  const missing: VaultNote[] = [];
  const existing = new Map(current.index.map(note => [note.id, note]));
  const membership = source && readDepartures(source.id);
  for (const note of next.notes) {
    const old = existing.get(note.id);
    if (source && old && old.folderId !== source.id) {
      const versions = current.history[note.id] ?? [];
      const at = Math.max(old.updatedAt, ...versions.map(v => v.at));
      const admission = folderNoteAdmission(old, source.id, note, membership!, at);
      if (admission === "wait" || admission === "ignore") continue;
      if (at > note.updatedAt) continue;
      if (at === note.updatedAt && admission !== "move") {
        await ensureMistNode();
        const local = await readVaultNote(old, versions, async cid => extractParts(new TextDecoder().decode(await storage_get(cid))));
        if (mergeRecords([local], [note], {}, {}).records[0] === local) continue;
      }
    }
    const stored = await materializeNote(note, put);
    if (!stored) { missing.push(note); continue; }
    index.push(stored.meta);
    if (stored.history.length) history[note.id] = stored.history;
  }

  const stagedNotes = staged ? pendingState(staged, current).notes : [];
  const pendingNotes = mergeRecords(missing, stagedNotes.filter(note =>
    !next.notes.some(candidate => candidate.id === note.id && candidate.updatedAt >= note.updatedAt)), {}, next.tombstones.notes).records;
  const pendingShell: Omit<VaultState, "notes" | "folders" | "tombstones"> = next.schema === SCOPE_SCHEMA
      ? { schema: SCOPE_SCHEMA, rootId: next.rootId, provisional: next.provisional, moves: {} }
      : { schema: INDEX_SCHEMA, settings: null, migrationFolders: [...new Set(pendingNotes.flatMap(n => n.folderId ? [n.folderId] : []))] };
  const pending: PendingApply | null = pendingNotes.length
    ? { value: { ...pendingShell, notes: pendingNotes, folders: [], tombstones: emptyTombstones() },
      expected: { notes: Object.assign(Object.create(null), Object.fromEntries(
        pendingNotes.filter((note) => Object.hasOwn(expected.notes, note.id)).map((note) => [note.id, expected.notes[note.id]]))),
        folders: Object.create(null) } } : null;
  let pendingCid: string | null = null;
  if (pending) {
    if (!nodeReady) { await ensureMistNode(); nodeReady = true; }
    pendingCid = await storage_add("pending-notes.json", new TextEncoder().encode(JSON.stringify(pending)));
  }

  // Revision checks and all local writes stay in this synchronous block.
  const raw = readRaw();
  if (raw[ROTATIONS_KEY] !== current.raw[ROTATIONS_KEY] || raw[PENDING_ROTATIONS_KEY] !== current.raw[PENDING_ROTATIONS_KEY])
    throw new Error("Folder rotations changed during restore");
  const latestIndex = new Map(storedArray<NoteMeta>(raw[INDEX_KEY]).map((note) => [note.id, note]));
  const latestFolders = new Map(storedArray<Folder>(raw[FOLDERS_KEY]).map((folder) => [folder.id, folder]));
  const latestHistory = storedHistory(raw[HISTORY_KEY]);
  const latestDeleted = readTombstones();
  const originalIndex = [...latestIndex.values()];
  const originalFolders = [...latestFolders.values()];
  const originalFolderMap = new Map(latestFolders);
  const originalNoteMap = new Map(latestIndex);
  if (deletion && (latestDeleted.folders[deletion.id] !== deletion.at || latestFolders.has(deletion.id))) return null;
  const root = room && (originalFolders.find(folder => folder.roomId === room) ?? removed);
  if (scoped && !root) return null;
  const candidateNotes = new Map(index.map((note) => [note.id, note]));
  const checkpointNotes = new Map(next.notes.map(note => [note.id, note]));
  const candidateFolders = new Map(next.folders.map((folder) => [folder.id, folder]));
  const missingIds = new Set(missing.map((note) => note.id));
  const from = root ? root.id : null;
  const destination = scoped ? next.rootId! : null;
  const aliasUpdates = remapFolderJournals(indexAliases, [...latestFolders.keys()]);
  if (indexAliases.size) {
    if (raw[FOLDERS_KEY] !== current.raw[FOLDERS_KEY]) throw new Error("Folders changed while reconciling the vault index");
    latestFolders.clear();
    for (const folder of originalFolders) {
      const id = indexAliases.get(folder.id) ?? folder.id;
      const parentId = folder.parentId && (indexAliases.get(folder.parentId) ?? folder.parentId);
      latestFolders.set(id, { ...folder, id, parentId: parentId === id ? null : parentId });
    }
    for (const note of originalIndex) {
      const folderId = note.folderId && indexAliases.get(note.folderId);
      const retiredId = note.unfiledByFolderDeletion && indexAliases.get(note.unfiledByFolderDeletion);
      if (folderId || retiredId) latestIndex.set(note.id, { ...note, ...(folderId && { folderId }),
        ...(retiredId && { unfiledByFolderDeletion: retiredId }) });
    }
  }
  const journalKey = from === null ? UNFILED_DEPARTURES : departureKey(from);
  const afterAliases = (key: string) => Object.hasOwn(aliasUpdates, key) ? aliasUpdates[key] : localStorage.getItem(key);
  const journal = parseDepartures(afterAliases(journalKey));
  const otherJournals = new Map<string, ReturnType<typeof readDepartures>>();
  function membershipJournal(folderId: string | null) {
    if (scoped || folderId === null) return journal;
    let existing = otherJournals.get(folderId);
    if (!existing) {
      existing = parseDepartures(afterAliases(departureKey(folderId)));
      otherJournals.set(folderId, existing);
    }
    return existing;
  }
  const journalChanges: Record<string, string | null> = {};
  const retired = new Map<string, number>();
  const archive = retiredFolders();
  const revived = new Map<string, string>();
  let archiveChanged = false;
  const incomingEdits = latestNoteEdits(next.notes);
  const changedSinceCapture = (kind: keyof Tombstones, id: string) =>
    (expected[kind][id] ?? fingerprint(undefined, undefined)) !== fingerprint(
      (kind === "notes" ? originalNoteMap : originalFolderMap).get(id), latestDeleted[kind][id],
      kind === "notes" ? latestHistory[id] : undefined);
  if (root && destination !== root.id &&
      (changedSinceCapture("folders", root.id) || latestFolders.has(destination!))) return null;
  const aliases = new Map(indexAliases);
  const blockedMoves = new Map<string, string>();
  const ancestors = new Set<string>();
  const replacementRooms = new Set(rotations.values());
  for (let parent = root ? root.parentId : null; parent && !ancestors.has(parent); parent = latestFolders.get(parent)?.parentId ?? null) {
    ancestors.add(parent);
  }

  for (const kind of ["notes", "folders"] as const) {
    const candidates = kind === "notes" ? checkpointNotes : candidateFolders;
    const localEdits = kind === "folders" ? latestNoteEdits([...latestIndex.values()]) : undefined;
    const ids = new Set([...candidates.keys(), ...Object.keys(next.tombstones[kind])]);
    for (const id of ids) {
      const at = next.tombstones[kind][id];
      if (kind === "notes") {
        const old = latestIndex.get(id);
        const note = candidateNotes.get(id);
        const incomingNote = checkpointNotes.get(id);
        const belongs = !!old && (next.schema === LEGACY_SCHEMA || (old.folderId ?? null) === from ||
          (!scoped && !!next.migrationFolders?.includes(old.folderId!)));
        const move = next.moves?.[id];
        if (incomingNote) {
          const localRoom = incomingNote.folderId && latestFolders.get(incomingNote.folderId)?.roomId;
          if (next.schema === INDEX_SCHEMA && localRoom && unpublished.has(localRoom)) continue;
          if (!scoped && old && old.folderId !== incomingNote.folderId && old.membershipAt !== undefined &&
              incomingNote.membershipAt !== undefined && incomingNote.membershipAt < old.membershipAt) continue;
          if (scoped) {
            const revision = old && Math.max(old.updatedAt, ...(latestHistory[id] ?? []).map(v => v.at));
            const admission = folderNoteAdmission(old, from!, incomingNote, journal, revision);
            if (admission === "wait") blockedMoves.set(id, old!.folderId!);
            if (admission === "wait" || admission === "ignore") continue;
          }
          if (!scoped && old && !belongs && incomingNote.updatedAt <= Math.max(old.updatedAt, ...(latestHistory[id] ?? []).map(v => v.at))) continue;
        }
        if (missingIds.has(id)) continue;
        if (changedSinceCapture(kind, id)) continue;
        if (scoped && at !== undefined) {
          const revision = old ? Math.max(old.updatedAt, ...(latestHistory[id] ?? []).map(v => v.at)) : 0;
          const remove = mergeNoteDeparture(journal, id, at, move, belongs, revision, latestDeleted, to => {
            const key = departureKey(to);
            const other = key in journalChanges ? parseDepartures(journalChanges[key]) : readDepartures(to);
            other.members[id] = true;
            journalChanges[key] = JSON.stringify(other);
          });
          if (remove) { latestIndex.delete(id); delete latestHistory[id]; }
          continue;
        }
        if (note) {
          if ((latestDeleted.notes[id] ?? -1) >= note.updatedAt ||
              (membershipJournal(note.folderId).notes[id] ?? -1) >= note.updatedAt) continue;
          latestIndex.set(id, note);
          if (scoped) delete latestDeleted.notes[id];
          if (Object.hasOwn(history, id)) latestHistory[id] = history[id];
          else delete latestHistory[id];
        } else if (at !== undefined && belongs && old.updatedAt <= at) {
          latestIndex.delete(id);
          delete latestHistory[id];
        }
        if (at === undefined) continue;
        if (next.schema === INDEX_SCHEMA) {
          if (at < (journal.notes[id] ?? -1)) continue;
          const target = at === journal.notes[id] ? journal.targets[id] : undefined;
          journal.notes[id] = at;
          if (!target) delete journal.targets[id];
          if (belongs) journal.members[id] = true;
          if (target && (belongs || journal.members[id])) {
            const key = departureKey(target);
            const other = key in journalChanges ? parseDepartures(journalChanges[key]) : readDepartures(target);
            other.members[id] = true;
            journalChanges[key] = JSON.stringify(other);
          }
          if (!belongs && old) continue;
          if (target) {
            latestDeleted.notes[id] = Math.max(latestDeleted.notes[id] ?? 0, at - 1);
            continue;
          }
        }
        latestDeleted.notes[id] = Math.max(at, latestDeleted.notes[id] ?? 0);
      } else {
        if (changedSinceCapture(kind, id)) continue;
        const folder = candidateFolders.get(id);
        const previous = latestFolders.get(id);
        if (next.schema === INDEX_SCHEMA && previous?.roomId && unpublished.has(previous.roomId)) continue;
        const self = !!root && id === destination;
        if (folder) {
          if (scoped && previous && !self && previous.parentId !== from && previous.roomId !== folder.roomId) continue;
          if (scoped && !self && ancestors.has(id)) continue;
          const contentAt = Math.max(folder.contentAt ?? 0, incomingEdits.get(id) ?? 0);
          if (!folderSurvivesDeletion(folder.updatedAt, contentAt, latestDeleted.folders[id] ?? -1) ||
              (!self && (scoped || next.schema === LEGACY_SCHEMA) &&
               (membershipJournal(folder.parentId).folders[id] ?? -1) >= folder.updatedAt)) continue;
          if (scoped && folder.roomId && rotations.has(folder.roomId)) continue;
          const alias = scoped && folder.roomId && originalFolders.find(other => other.roomId === folder.roomId && other.id !== id);
          if (alias && !self) {
            if (!indexAliases.has(alias.id) && (!alias.awaitingRoot || changedSinceCapture("folders", alias.id))) continue;
            aliases.set(alias.id, id);
            latestFolders.delete(alias.id);
            for (const [key, item] of latestFolders) if (item.parentId === alias.id) latestFolders.set(key, { ...item, parentId: id });
            for (const [key, item] of latestIndex) if (item.folderId === alias.id) latestIndex.set(key, { ...item, folderId: id });
          }
          let parentId = next.schema === LEGACY_SCHEMA && previous?.roomId && replacementRooms.has(previous.roomId)
            ? previous.parentId : folder.parentId;
          if (self) {
            latestFolders.delete(root.id);
            parentId = root.parentId;
          }
          const { cfg: _cfg, hint: _hint, hintAt: _hintAt, hintVerified: _verified, contentAt: _contentAt, ...record } = folder;
          const stored = { ...previous, ...record, parentId, roomId: folder.roomId ?? previous?.roomId ?? crypto.randomUUID(),
            shared: folder.shared ?? previous?.shared ?? false };
          if (folder.contentAt !== undefined) stored.indexContentAt = contentAt;
          if (!folder.roomId && !previous?.roomId) stored.authorVaultDefault = true;
          if (previous?.roomId && folder.roomId && folder.roomId !== previous.roomId) delete stored.authorVaultDefault;
          if (self && next.provisional) stored.awaitingRoot = true;
          else if (folder.roomId) delete stored.awaitingRoot;
          latestFolders.set(id, stored);
          delete latestDeleted.folders[id];
          if (archive.delete(stored.roomId!)) {
            archiveChanged = true;
            revived.set(self ? from! : id, id);
          }
          if (self && id !== root.id) {
            aliases.set(root.id, id);
            for (const [key, item] of latestFolders) if (item.parentId === root.id) latestFolders.set(key, { ...item, parentId: id });
            for (const [key, item] of latestIndex) if (item.folderId === root.id) latestIndex.set(key, { ...item, folderId: id });
          }
        } else if (at !== undefined) {
          if (scoped && !self) {
            journal.folders[id] = Math.max(at, journal.folders[id] ?? 0);
            if (previous && previous.parentId === from && (previous.updatedAt ?? 0) <= at) {
              latestFolders.set(id, { ...previous, parentId: null, updatedAt: at });
            }
            continue;
          }
          const removedId = self ? from! : id;
          const contentAt = localEdits!.get(removedId) ?? 0;
          if (previous && folderSurvivesDeletion(previous.updatedAt ?? 0, Math.max(previous.indexContentAt ?? 0, contentAt), at)) continue;
          latestFolders.delete(removedId);
          latestDeleted.folders[id] = Math.max(at, latestDeleted.folders[id] ?? 0);
          const removedFolder = previous ?? (self ? root || undefined : undefined);
          if (removedFolder) {
            retired.set(removedId, at);
            if (removedFolder.roomId) {
              archive.set(removedFolder.roomId, { folder: removedFolder, at });
              archiveChanged = true;
            }
          }
        }
      }
    }
  }
  for (const [id, note] of latestIndex) {
    const deletedAt = note.folderId && retired.get(note.folderId);
    if (typeof deletedAt === "number") latestIndex.set(id, unfileDeletedFolderNote(note, deletedAt));
    const folderId = note.unfiledByFolderDeletion && revived.get(note.unfiledByFolderDeletion);
    if (folderId) latestIndex.set(id, refileDeletedFolderNote(note, folderId));
    if (folderId || (note.folderId && revived.has(note.folderId))) {
      const key = departureKey(folderId || note.folderId!);
      const restored = key === journalKey ? journal : parseDepartures(journalChanges[key] ?? localStorage.getItem(key));
      delete restored.notes[id];
      delete restored.targets[id];
      if (key !== journalKey) journalChanges[key] = JSON.stringify(restored);
    }
  }
  for (const [id, folder] of latestFolders) {
    const deletedAt = folder.parentId && retired.get(folder.parentId);
    if (typeof deletedAt === "number") latestFolders.set(id, { ...folder, parentId: null,
      updatedAt: Math.max(deletedAt, (folder.updatedAt ?? 0) + 1) });
  }
  const departures = recordDepartures(
    originalIndex.map(note => ({ ...note, folderId: aliases.get(note.folderId ?? "") ?? note.folderId })),
    [...latestIndex.values()],
    originalFolders.map(folder => ({ ...folder, id: aliases.get(folder.id) ?? folder.id,
      parentId: aliases.get(folder.parentId ?? "") ?? folder.parentId })),
    [...latestFolders.values()], latestDeleted);
  if (next.schema !== LEGACY_SCHEMA) {
    const recorded = parseDepartures(departures[journalKey] ?? null);
    // Explicit remote removals retain their move targets. Locally caused
    // departures, such as reparenting after a folder deletion, are additive.
    for (const kind of ["notes", "folders"] as const) {
      for (const [id, at] of Object.entries(recorded[kind])) journal[kind][id] = Math.max(at, journal[kind][id] ?? 0);
    }
    Object.assign(journal.members, recorded.members);
    const targetKey = destination ? departureKey(destination) : journalKey;
    if (destination && destination !== from) journalChanges[journalKey] = null;
    if (Object.keys(journal.notes).length || Object.keys(journal.folders).length ||
        Object.keys(journal.members).length || localStorage.getItem(targetKey) !== null) {
      journalChanges[targetKey] = JSON.stringify(journal);
    }
  }
  const settings = raw[APP_SETTINGS_KEY] === expected.settings && next.settings
    ? JSON.stringify(mergeSettings(readAppSettingsRevision(), next.settings)) : raw[APP_SETTINGS_KEY];
  const migrating = new Set([...(departures[MIGRATIONS_KEY] ? new Set<string>(JSON.parse(departures[MIGRATIONS_KEY])) : migratingFolders())]
    .map(id => indexAliases.get(id) ?? id));
  if (!scoped) {
    const recovery = next.schema === LEGACY_SCHEMA ? next.folders.map(folder => folder.id) : next.migrationFolders ?? [];
    for (const id of recovery) if (latestFolders.has(id)) migrating.add(id);
    for (const note of next.notes) if (note.folderId) migrating.add(note.folderId);
  }
  const values = { [INDEX_KEY]: JSON.stringify([...latestIndex.values()]),
    [MIGRATIONS_KEY]: migrating.size ? JSON.stringify([...migrating]) : null,
    [FOLDERS_KEY]: JSON.stringify([...latestFolders.values()]), [HISTORY_KEY]: JSON.stringify(latestHistory),
    [TOMBSTONES_KEY]: JSON.stringify(latestDeleted), [APP_SETTINGS_KEY]: settings };
  const updates: Record<string, string | null> = { ...aliasUpdates, ...departures, ...values, ...journalChanges };
  if (!scoped) updates[INDEX_PENDING_FOLDERS_KEY] = pending
    ? JSON.stringify([...new Set(pending.value.notes.flatMap(n => n.folderId ? [n.folderId] : []))]) : null;
  if (archiveChanged) updates[RETIRED_KEY] = JSON.stringify([...archive]);
  if (next.schema === INDEX_SCHEMA) {
    if (next.rotations?.length) updates[ROTATIONS_KEY] = JSON.stringify(next.rotations);
    const remaining = localRotations.filter(edge => !rotations.has(edge.oldRoomId));
    if (remaining.length !== localRotations.length) updates[PENDING_ROTATIONS_KEY] = JSON.stringify(remaining);
    const locations = checkpointLocations();
    for (const f of incoming.folders) {
      if (!f.roomId) continue;
      const location = locations.get(f.roomId);
      const previous = location?.cfg ?? inviteHint(location?.hint, f.roomId, location?.hintAt, location?.hintVerified);
      const setting = f.cfg ?? inviteHint(f.hint, f.roomId, f.hintAt, f.hintVerified);
      if (!location || setting && newerConfig(setting, previous)) locations.set(f.roomId, indexConfig(setting));
    }
    if (locations.size) updates[LOCATIONS_KEY] = JSON.stringify([...locations]);
    const configs = readScopeConfigs();
    let changed = false;
    for (const { id, roomId, cfg, hint, hintAt, hintVerified } of next.folders) {
      if (!roomId || latestFolders.get(id)?.roomId !== (rotations.get(roomId) ?? roomId)) continue;
      const setting = cfg ?? inviteHint(hint, roomId, hintAt, hintVerified);
      const existing = configs.get(roomId);
      if (setting && newerConfig(setting, existing)) {
        configs.set(roomId, setting);
        changed = true;
      }
    }
    if (changed) updates[CONFIGS_KEY] = JSON.stringify([...configs].sort(([a], [b]) => a < b ? -1 : 1));
  }
  if (deletion && latestFolders.get(deletion.id)?.roomId === room) {
    updates[DELETIONS_KEY] = JSON.stringify(deletedScopes().filter(item => item.roomId !== room));
  }
  const changed = Object.entries(updates).some(([key, value]) => localStorage.getItem(key) !== value);
  if (changed || pendingCid !== localStorage.getItem(pendingKey)) {
    writeStores({ ...updates, [pendingKey]: pendingCid });
    if (changed) notifyNoteChange(scoped ? "folder-vault" : "vault");
  }
  deferMoves?.(blockedMoves);
  return pending;
}

function createAdapter(room?: string) {
  try { initializeMetadata(); } catch { /* Retry before reading or applying vault data. */ }
  const schema = room ? SCOPE_SCHEMA : INDEX_SCHEMA;
  const captures = new WeakMap<VaultState, Revisions>();
  const remoteInputs = new WeakMap<VaultState, VaultState>();
  const migrationListeners = new Set<() => void>();
  let pending: PendingApply | null = null;
  let deferredMoves = new Map<string, string>();
  let deletion: DeletedScope | undefined;
  let pendingKey: string | undefined;
  let lastSnapshot: VaultState | undefined;
  let lastRemote: VaultState | undefined;
  let personalStorage: Storage | undefined;
  let beforeSave: ReturnType<typeof loadAppState> | undefined;
  let tail = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const result = tail.then(run);
    tail = result.then(() => {}, () => {});
    return result;
  };
  const load = async () => {
    if (pendingKey) return pendingKey;
    const key = room ? await folderPendingKey(room) : INDEX_PENDING_KEY;
    pending = await readPending(key);
    pendingKey = key;
    return key;
  };
  const checked = (value: unknown, headSchema?: string) => {
    if (room && roomRevoked(room)) throw new Error("Folder invite revoked");
    const state = parseState(value, Date.now() + MAX_CLOCK_AHEAD_MS);
    // Older writers signed compact v2 payloads with a v1 head.
    const oldIndex = !room && headSchema === LEGACY_SCHEMA && state.schema === INDEX_SCHEMA && !state.migrationFolders;
    if (headSchema !== undefined && state.schema !== headSchema && !oldIndex) throw new Error("Checkpoint schema differs from head");
    if (room) {
      if (state.schema !== SCOPE_SCHEMA ||
          state.folders.some(folder => (folder.id === state.rootId) !== (folder.roomId === room))) {
        throw new Error("Wrong folder vault");
      }
    } else if (state.schema === SCOPE_SCHEMA) throw new Error("Wrong vault index");
    return state;
  };
  const applyPending = async (key: string) => {
    if (!pending) return;
    const migrating = !room && pending.value.notes.some(note => note.folderId);
    const staged = pendingState(pending, await capture(pending.value.schema, room, [], undefined, false, lastRemote));
    pending = await applyState(staged, key, room, pending.expected, undefined, undefined, undefined, lastRemote);
    if (migrating && !pending?.value.notes.some(note => note.folderId)) {
      for (const onChange of migrationListeners) onChange();
    }
  };
  return {
    app: "tc-note",
    schema,
    ...(!room && { legacySchemas: [LEGACY_SCHEMA] }),
    canSave(rootId: string) {
      const journal = readDepartures(rootId);
      const missing = Object.entries(journal.pendingBackup).filter(([id, at]) => journal.notes[id] === at);
      if (!missing.length) return true;
      const available = new Set(retainedNotes().filter(item => item.source === room).map(item => item.note.id));
      for (const n of lastRemote?.notes ?? []) available.add(n.id);
      for (const n of storedArray<NoteMeta>(localStorage.getItem(INDEX_KEY))) {
        if (n.folderId === rootId && n.updatedAt > journal.notes[n.id]) available.add(n.id);
      }
      return missing.every(([id]) => available.has(id));
    },
    checkpoint(restored: boolean) {
      if (!lastSnapshot) return;
      if (!restored) return { checkpoint: lastSnapshot };
      if (lastRemote) return { checkpoint: lastRemote, afterRestore: lastSnapshot };
    },
    setDeletion(value: DeletedScope | undefined) { deletion = value; },
    hasPendingNotes: () => !!pending,
    readyToRetryMoves() {
      if (!deferredMoves.size) return false;
      const root = migrateFolderRooms().find(folder => folder.roomId === room);
      if (!root) return false;
      const journal = readDepartures(root.id);
      const owners = new Map(storedArray<NoteMeta>(localStorage.getItem(INDEX_KEY)).map(note => [note.id, note.folderId]));
      let ready = false;
      for (const [id, from] of deferredMoves) {
        if (owners.get(id) !== from || journal.members[id]) {
          deferredMoves.delete(id);
          ready = true;
        }
      }
      return ready;
    },
    snapshot: () => serial(async () => {
      if (room && roomRevoked(room)) throw new Error("Folder invite revoked");
      const removed = deletion ?? (room && deletedScopes().find(item => item.roomId === room &&
        !storedArray<Folder>(localStorage.getItem(FOLDERS_KEY)).some(folder => folder.roomId === room)));
      const retained = removed && (retainedNotes().some(item => item.source === room) ||
        Object.keys(readDepartures(removed.id).pendingBackup).length > 0);
      if (removed && !retained) {
        const tombstones = emptyTombstones();
        tombstones.folders[removed.id] = removed.at;
        return lastSnapshot = { schema: SCOPE_SCHEMA, rootId: removed.id, provisional: false, folders: [], notes: [], moves: {}, tombstones } satisfies VaultState;
      }
      const key = await load();
      await applyPending(key);
      const retired = removed ? retiredFolders().get(removed.roomId)?.folder : undefined;
      const current = await capture(schema, room, [], retired, true, lastRemote);
      const staged = pending && pendingState(pending, current);
      if (staged) {
        const recovery: VaultState = staged.schema === LEGACY_SCHEMA ? { ...staged, schema: INDEX_SCHEMA, settings: null,
          migrationFolders: [...new Set(staged.notes.flatMap(note => note.folderId ? [note.folderId] : []))] } : staged;
        current.state = mergeStates(current.state, recovery);
      }
      const empty = { ...current.state, notes: [], folders: [], tombstones: emptyTombstones(),
        ...(room ? { moves: {} } : current.state.schema === INDEX_SCHEMA ? { settings: null } : {}) };
      current.state = mergeStates(current.state, empty);
      pruneStoredTombstones(current);
      captures.set(current.state, revisions(current));
      lastSnapshot = current.state;
      if (personalStorage) {
        beforeSave = loadAppState("tc-note", personalStorage);
        offeredIndex(current.state, personalStorage);
      }
      return current.state;
    }),
    parse: (value: unknown, headSchema?: string) => lastRemote = checked(value, headSchema),
    merge: (local, remote) => {
      const result = mergeStates(local, remote);
      const captured = captures.get(local);
      if (captured) {
        captures.set(result, captured);
        remoteInputs.set(result, remote);
      }
      return result;
    },
    apply: (value) => {
      // Reconcile the remote input with live membership. A published source
      // can deliberately still contain a note the user has already moved.
      const incoming = checked(remoteInputs.get(value) ?? value);
      return serial(async () => {
        if (deletion) {
          // A concurrent edit can outrank a queued deletion. Apply that root
          // and cancel the deletion in the same transaction as its contents.
          const { id, at } = deletion;
          const winner = incoming.folders.find(f => f.roomId === room);
          const contentAt = latestNoteEdits(incoming.notes).get(incoming.rootId ?? id) ?? 0;
          if (!winner || !folderSurvivesDeletion(winner.updatedAt, contentAt, at)) {
            const later = incoming.tombstones.folders[id];
            if (later > at) {
              const queued = deletedScopes();
              const deleted = readTombstones();
              const archive = retiredFolders();
              const retired = room && archive.get(room);
              if (deleted.folders[id] === at) {
                deleted.folders[id] = later;
                if (retired) archive.set(room!, { ...retired, at: later });
                writeStores({ [TOMBSTONES_KEY]: JSON.stringify(deleted),
                  ...(retired && { [RETIRED_KEY]: JSON.stringify([...archive]) }),
                  [DELETIONS_KEY]: JSON.stringify(queued.map(item => item.roomId === room ? { ...item, at: later } : item)) });
                deletion = { ...deletion, at: later };
                notifyNoteChange("folder-vault");
              }
            }
            return;
          }
        }
        const key = await load();
        if (!deletion) await applyPending(key);
        pending = await applyState(incoming, key, room, captures.get(value), pending ?? undefined,
          moves => { deferredMoves = moves; }, deletion, lastRemote);
        if (deferredMoves.size) {
          // Keep the remote head authoritative until the source confirms
          // departure. Saving a partial destination could lose the move.
          throw new Error("Waiting for the source folder to confirm a note move");
        }
      });
    },
    parts: {
      // IDs are content hashes, so a part that is already uploaded need not be read again.
      immutable: true,
      list: listParts,
      read: readPart,
      has: async (id) => { try { return (await readPart(id)) !== null; } catch { return false; } },
      write: async (id, bytes) => {
        await writePart(id, bytes);
        await serial(async () => applyPending(await load()));
      },
    },
    subscribe: (onChange) => {
      personalStorage = room ? undefined : browserStorage();
      const storage = personalStorage;
      // A clean local save compares the submitted snapshot with a second read.
      // A dirty save, partial upload or a restore cannot attest to that read.
      const offReceipt = storage && subscribeSettings(() => {
        if (!beforeSave || !lastSnapshot) return;
        const after = loadAppState("tc-note", storage);
        if (!after.lastHash || after.dirty || after.omitted.length || after.scope !== beforeSave.scope ||
            after.lastSeq !== beforeSave.lastSeq + 1 || after.restoredAt !== beforeSave.restoredAt || !after.savedAt) return;
        beforeSave = undefined;
        if (acknowledgeCheckpoint(null, lastSnapshot, storage)) queueMicrotask(() => notifyNoteChange("local"));
      }, storage, new EventTarget(), "tc-note");
      const unsubscribe = subscribeNoteChanges(change => {
        if (change.origin !== "vault") onChange();
      });
      migrationListeners.add(onChange);
      return () => { offReceipt?.(); unsubscribe(); migrationListeners.delete(onChange); };
    },
  } satisfies VaultAdapter<VaultState> & {
    canSave(rootId: string): boolean;
    checkpoint(restored: boolean): { checkpoint: VaultState; afterRestore?: VaultState } | undefined;
    hasPendingNotes(): boolean;
    readyToRetryMoves(): boolean;
    setDeletion(value: DeletedScope | undefined): void;
  };
}

export function createVaultAdapter() {
  return createAdapter();
}

export function createFolderVaultAdapter(roomId: string) {
  return createAdapter(roomId);
}
