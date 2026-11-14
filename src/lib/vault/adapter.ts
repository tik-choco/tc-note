import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { ensureMistNode } from "../mistNode";
import { markdownToPlainText, type Folder, type NoteMeta } from "../mistlib";
import { notifyNoteChange, subscribeNoteChanges } from "../noteChanges";
import { emptyTombstones, initializeMetadata, MAX_CLOCK_AHEAD_MS, readTombstones, TOMBSTONES_KEY,
  TOMBSTONE_RETENTION_MS, validTimestamp, type Tombstones } from "./metadata";
import { extractParts, hydrateParts, listParts, readPart, writePart } from "./parts";
import { writeStores } from "./storage";
import type { VaultAdapter } from "./types";

const SCHEMA = "tc-note/vault/1" as const;
const INDEX_KEY = "tc-note:index";
const FOLDERS_KEY = "tc-note:folders";
const HISTORY_KEY = "tc-note:history";
const PENDING_KEY = "tc-note:vault-pending-v1";
const STORE_KEYS = [INDEX_KEY, FOLDERS_KEY, HISTORY_KEY, TOMBSTONES_KEY] as const;
const MAX_RECORDS = 10000;
const MAX_TOMBSTONES = 50000;
const MAX_VERSIONS = 50000;
const MAX_TEXT = 32 * 1024 * 1024;
const MAX_TOTAL = 128 * 1024 * 1024;

export interface VaultVersion {
  at: number;
  markdown: string;
}

export interface VaultNote {
  id: string;
  title: string;
  markdown: string;
  folderId: string | null;
  favorite: boolean;
  updatedAt: number;
  history: VaultVersion[];
  encoding?: "parts-v1";
}

export interface VaultFolder {
  id: string;
  name: string;
  parentId: string | null;
  updatedAt: number;
}

export interface VaultState {
  schema: typeof SCHEMA;
  notes: VaultNote[];
  folders: VaultFolder[];
  tombstones: Tombstones;
}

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

function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid vault object");
  const result = value as Record<string, unknown>;
  const actual = Object.keys(result);
  if (actual.length !== keys.length || keys.some((key) => !Object.hasOwn(result, key))) {
    throw new Error("Invalid vault fields");
  }
  return result;
}

function string(value: unknown, max: number, allowEmpty = true): string {
  if (typeof value !== "string" || value.length > max || (!allowEmpty && !value.length)) {
    throw new Error("Invalid vault string");
  }
  return value;
}

function id(value: unknown): string {
  return string(value, 256, false);
}

function nullableId(value: unknown): string | null {
  return value === null ? null : id(value);
}

function timestamp(value: unknown, ceiling = Infinity): number {
  if (!validTimestamp(value, ceiling)) throw new Error("Invalid vault timestamp");
  return value;
}

function parseState(value: unknown, ceiling = Infinity): VaultState {
  const root = object(value, ["schema", "notes", "folders", "tombstones"]);
  if (root.schema !== SCHEMA || !Array.isArray(root.notes) || !Array.isArray(root.folders) ||
      root.notes.length > MAX_RECORDS || root.folders.length > MAX_RECORDS) {
    throw new Error("Invalid vault state");
  }
  let total = 0;
  let versionCount = 0;
  const count = (text: string): string => {
    total += text.length;
    if (total > MAX_TOTAL) throw new Error("Vault state is too large");
    return text;
  };
  const notes: VaultNote[] = root.notes.map((value): VaultNote => {
    const encoded = value !== null && typeof value === "object" && Object.hasOwn(value, "encoding");
    const note = object(value, ["id", "title", "markdown", "folderId", "favorite", "updatedAt", "history",
      ...(encoded ? ["encoding"] : [])]);
    if (encoded && note.encoding !== "parts-v1") throw new Error("Invalid note encoding");
    if (typeof note.favorite !== "boolean" || !Array.isArray(note.history) || note.history.length > 100) {
      throw new Error("Invalid vault note");
    }
    versionCount += note.history.length;
    if (versionCount > MAX_VERSIONS) throw new Error("Too many note versions");
    const history = note.history.map((value): VaultVersion => {
      const version = object(value, ["at", "markdown"]);
      return { at: timestamp(version.at, ceiling), markdown: count(string(version.markdown, MAX_TEXT)) };
    });
    return {
      id: count(id(note.id)), title: count(string(note.title, 4096)), markdown: count(string(note.markdown, MAX_TEXT)),
      folderId: nullableId(note.folderId), favorite: note.favorite,
      updatedAt: Math.max(timestamp(note.updatedAt, ceiling), ...history.map((version) => version.at)), history,
      ...(encoded ? { encoding: "parts-v1" as const } : {}),
    };
  });
  const folders: VaultFolder[] = root.folders.map((value): VaultFolder => {
    const folder = object(value, ["id", "name", "parentId", "updatedAt"]);
    return { id: count(id(folder.id)), name: count(string(folder.name, 4096)),
      parentId: nullableId(folder.parentId), updatedAt: timestamp(folder.updatedAt, ceiling) };
  });
  for (const records of [notes, folders]) {
    if (new Set(records.map((record) => record.id)).size !== records.length) throw new Error("Duplicate vault id");
    records.sort((a, b) => compare(a.id, b.id));
  }
  const rawTombstones = object(root.tombstones, ["notes", "folders"]);
  const tombstones = emptyTombstones();
  for (const kind of ["notes", "folders"] as const) {
    const raw = rawTombstones[kind];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid vault tombstones");
    const entries = Object.entries(raw);
    if (entries.length > MAX_TOMBSTONES) throw new Error("Too many vault tombstones");
    entries.sort(([a], [b]) => compare(a, b));
    for (const [key, at] of entries) tombstones[kind][count(id(key))] = timestamp(at, ceiling);
  }
  const result: VaultState = { schema: SCHEMA, notes, folders, tombstones };
  listParts(result);
  const json = JSON.stringify(result);
  if (json.length > MAX_TOTAL) throw new Error("Vault state is too large");
  let bytes = 0;
  for (let i = 0; i < json.length; i++) {
    const char = json.charCodeAt(i);
    if (char < 0x80) bytes++;
    else if (char < 0x800) bytes += 2;
    else if (char >= 0xd800 && char <= 0xdbff && i + 1 < json.length &&
             json.charCodeAt(i + 1) >= 0xdc00 && json.charCodeAt(i + 1) <= 0xdfff) { bytes += 4; i++; }
    else bytes += 3;
    if (bytes > MAX_TOTAL) throw new Error("Vault state is too large");
  }
  return result;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function mergeRecords<T extends { id: string; updatedAt: number }>(
  left: T[], right: T[], leftDeleted: Record<string, number>, rightDeleted: Record<string, number>,
): { records: T[]; deleted: Record<string, number> } {
  const records = new Map<string, T>();
  for (const record of [...left, ...right]) {
    const previous = records.get(record.id);
    if (!previous || record.updatedAt > previous.updatedAt ||
        (record.updatedAt === previous.updatedAt && compare(JSON.stringify(record), JSON.stringify(previous)) > 0)) {
      records.set(record.id, record);
    }
  }
  const deleted: Record<string, number> = Object.create(null);
  for (const [key, at] of [...Object.entries(leftDeleted), ...Object.entries(rightDeleted)]) {
    if (!Object.hasOwn(deleted, key) || at > deleted[key]) deleted[key] = at;
  }
  for (const key of Object.keys(deleted)) {
    const record = records.get(key);
    if (record && deleted[key] >= record.updatedAt) records.delete(key);
    else if (record) delete deleted[key];
  }
  return {
    records: Array.from(records.values()).sort((a, b) => compare(a.id, b.id)),
    deleted: Object.fromEntries(Object.entries(deleted).sort(([a], [b]) => compare(a, b))),
  };
}

function mergeStates(local: VaultState, remote: VaultState): VaultState {
  if (local === remote || JSON.stringify(local) === JSON.stringify(remote)) return local;
  const notes = mergeRecords(local.notes, remote.notes, local.tombstones.notes, remote.tombstones.notes);
  const folders = mergeRecords(local.folders, remote.folders, local.tombstones.folders, remote.tombstones.folders);
  return parseState({ schema: SCHEMA, notes: notes.records, folders: folders.records,
    tombstones: { notes: notes.deleted, folders: folders.deleted } });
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

async function capture(): Promise<Captured> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const baseline = initializeMetadata();
    const raw = readRaw();
    const index = storedArray<NoteMeta>(raw[INDEX_KEY]);
    const folders = storedArray<Folder>(raw[FOLDERS_KEY]);
    const history = storedHistory(raw[HISTORY_KEY]);
    const tombstones = readTombstones();
    if (index.length > MAX_RECORDS || folders.length > MAX_RECORDS) throw new Error("Note store is too large");
    const notes: VaultNote[] = [];
    let nodeReady = false;
    let contentSize = 0;
    let versionCount = 0;
    const content = new Map<string, string>();
    const extracted = new Map<string, string>();
    const read = async (cid: string): Promise<string> => {
      const cached = extracted.get(cid);
      if (cached !== undefined) {
        contentSize += cached.length;
        if (contentSize > MAX_TOTAL) throw new Error("Note store is too large");
        return cached;
      }
      if (!nodeReady) { await ensureMistNode(); nodeReady = true; }
      const bytes = await storage_get(cid);
      const text = new TextDecoder().decode(bytes);
      const compact = await extractParts(text);
      if (compact.length > MAX_TEXT) throw new Error("Note is too large");
      content.set(cid, text);
      contentSize += compact.length;
      if (contentSize > MAX_TOTAL) throw new Error("Note store is too large");
      extracted.set(cid, compact);
      return compact;
    };
    for (const meta of index) {
      if (!meta || typeof meta !== "object" || (meta.cid !== null && typeof meta.cid !== "string")) {
        throw new Error("Invalid note index");
      }
      const versions = Object.hasOwn(history, meta.id) ? history[meta.id] : [];
      if (!Array.isArray(versions) || versions.length > 100) throw new Error("Invalid note history");
      versionCount += versions.length;
      if (versionCount > MAX_VERSIONS) throw new Error("Too many note versions");
      const savedVersions: VaultVersion[] = [];
      for (const version of versions) {
        if (!version || typeof version.cid !== "string" || !version.cid) throw new Error("Invalid note version");
        savedVersions.push({ at: timestamp(version.at), markdown: await read(version.cid) });
      }
      notes.push({ id: meta.id, title: meta.title, markdown: meta.cid ? await read(meta.cid) : "",
        folderId: meta.folderId ?? null, favorite: meta.favorite ?? false,
        updatedAt: Math.max(timestamp(meta.updatedAt), ...savedVersions.map((version) => version.at)), history: savedVersions,
        encoding: "parts-v1" });
    }
    const state = parseState({ schema: SCHEMA, notes,
      folders: folders.map((folder) => ({ id: folder.id, name: folder.name,
        parentId: folder.parentId ?? null, updatedAt: folder.updatedAt ?? baseline })), tombstones });
    if (sameRaw(raw, readRaw())) return { state, raw, index, folders, history, content };
  }
  throw new Error("Notes changed while reading vault state");
}

function pruneStoredTombstones(current: Captured): void {
  if (current.raw[TOMBSTONES_KEY] === null || !sameRaw(current.raw, readRaw())) return;
  const tombstones = current.state.tombstones;
  const retained = emptyTombstones();
  let changed = false;
  for (const kind of ["notes", "folders"] as const) {
    const live = new Set(current.state[kind].map((record) => record.id));
    for (const [key, at] of Object.entries(tombstones[kind])) {
      if (at < Date.now() - TOMBSTONE_RETENTION_MS && !live.has(key)) changed = true;
      else retained[kind][key] = at;
    }
  }
  if (changed) {
    localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(retained));
    current.state = { ...current.state, tombstones: retained };
    current.raw = readRaw();
  }
}

function fingerprint(record: unknown, deleted: number | undefined, history?: StoredVersion[]): string {
  return JSON.stringify([record, deleted, history]);
}

interface Revisions { notes: Record<string, string>; folders: Record<string, string> }
interface PendingApply { value: VaultState; expected: Revisions }

function revisions(current: Captured): Revisions {
  const deleted = current.raw[TOMBSTONES_KEY] === null ? emptyTombstones()
    : JSON.parse(current.raw[TOMBSTONES_KEY]!) as Tombstones;
  const result: Revisions = { notes: Object.create(null), folders: Object.create(null) };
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

async function readPending(): Promise<PendingApply | null> {
  const cid = localStorage.getItem(PENDING_KEY);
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

async function applyState(incoming: VaultState, expected?: Revisions): Promise<PendingApply | null> {
  const current = await capture();
  expected ??= revisions(current);
  const next = mergeStates(current.state, incoming);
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
  for (const note of next.notes) {
    const markdown = note.encoding ? await hydrateParts(note.markdown) : note.markdown;
    const versions = await Promise.all(note.history.map(async (version) => ({ ...version,
      markdown: note.encoding ? await hydrateParts(version.markdown) : version.markdown })));
    if (markdown === null || versions.some((version) => version.markdown === null)) {
      missing.push(note);
      continue;
    }
    const cid = await put(`${note.id}.md`, markdown);
    index.push({ id: note.id, title: note.title, cid, updatedAt: note.updatedAt,
      favorite: note.favorite, folderId: note.folderId, preview: markdownToPlainText(markdown, 120) });
    if (note.history.length) {
      history[note.id] = [];
      for (const version of versions) {
        history[note.id].push({ cid: await put(`${note.id}.md`, version.markdown!),
          at: version.at, chars: version.markdown!.length });
      }
    }
  }

  const pending: PendingApply | null = missing.length
    ? { value: { schema: SCHEMA, notes: missing, folders: [], tombstones: emptyTombstones() },
      expected: { notes: Object.assign(Object.create(null), Object.fromEntries(
        missing.filter((note) => Object.hasOwn(expected.notes, note.id)).map((note) => [note.id, expected.notes[note.id]]))),
        folders: Object.create(null) } } : null;
  let pendingCid: string | null = null;
  if (pending) {
    if (!nodeReady) { await ensureMistNode(); nodeReady = true; }
    pendingCid = await storage_add("pending-notes.json", new TextEncoder().encode(JSON.stringify(pending)));
  }

  // Revision checks and all local writes stay in this synchronous block.
  const raw = readRaw();
  const latestIndex = new Map(storedArray<NoteMeta>(raw[INDEX_KEY]).map((note) => [note.id, note]));
  const latestFolders = new Map(storedArray<Folder>(raw[FOLDERS_KEY]).map((folder) => [folder.id, folder]));
  const latestHistory = storedHistory(raw[HISTORY_KEY]);
  const latestDeleted = readTombstones();
  const candidateNotes = new Map(index.map((note) => [note.id, note]));
  const candidateFolders = new Map(next.folders.map((folder) => [folder.id, folder]));
  const missingIds = new Set(missing.map((note) => note.id));
  for (const kind of ["notes", "folders"] as const) {
    const latest = kind === "notes" ? latestIndex : latestFolders;
    const candidates = kind === "notes" ? candidateNotes : candidateFolders;
    const ids = new Set([...latest.keys(), ...candidates.keys(), ...Object.keys(next.tombstones[kind])]);
    for (const id of ids) {
      if (kind === "notes" && missingIds.has(id)) continue;
      if ((expected[kind][id] ?? fingerprint(undefined, undefined)) !==
          fingerprint(latest.get(id), latestDeleted[kind][id], kind === "notes" ? latestHistory[id] : undefined)) continue;
      if (kind === "notes") {
        const note = candidateNotes.get(id);
        if (note) latestIndex.set(id, note);
        else latestIndex.delete(id);
        if (Object.hasOwn(history, id)) latestHistory[id] = history[id];
        else delete latestHistory[id];
      } else {
        const folder = candidateFolders.get(id);
        const previous = latestFolders.get(id);
        if (folder) latestFolders.set(id, { ...folder, ...(previous?.roomId != null ? { roomId: previous.roomId } : {}) });
        else latestFolders.delete(id);
      }
      const at = next.tombstones[kind][id];
      if (at !== undefined) latestDeleted[kind][id] = Math.max(at, latestDeleted[kind][id] ?? 0);
    }
  }
  const values: RawStores = { [INDEX_KEY]: JSON.stringify([...latestIndex.values()]),
    [FOLDERS_KEY]: JSON.stringify([...latestFolders.values()]), [HISTORY_KEY]: JSON.stringify(latestHistory),
    [TOMBSTONES_KEY]: JSON.stringify(latestDeleted) };
  const changed = !sameRaw(raw, values);
  if (changed || pendingCid !== localStorage.getItem(PENDING_KEY)) {
    writeStores({ ...values, [PENDING_KEY]: pendingCid });
    if (changed) notifyNoteChange("vault");
  }
  return pending;
}

export function createVaultAdapter(): VaultAdapter<VaultState> {
  try { initializeMetadata(); } catch { /* Retry before reading or applying vault data. */ }
  const captures = new WeakMap<VaultState, Revisions>();
  let pending: PendingApply | null = null;
  let loaded = false;
  let tail = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const result = tail.then(run);
    tail = result.then(() => {}, () => {});
    return result;
  };
  const load = async () => {
    if (!loaded) { pending = await readPending(); loaded = true; }
  };
  return {
    app: "tc-note",
    schema: SCHEMA,
    snapshot: () => serial(async () => {
      await load();
      if (pending) pending = await applyState(pending.value, pending.expected);
      const current = await capture();
      if (pending) current.state = mergeStates(current.state, pendingState(pending, current));
      current.state = mergeStates(current.state, { schema: SCHEMA, notes: [], folders: [], tombstones: emptyTombstones() });
      pruneStoredTombstones(current);
      captures.set(current.state, revisions(current));
      return current.state;
    }),
    parse: (value) => parseState(value, Date.now() + MAX_CLOCK_AHEAD_MS),
    merge: (local, remote) => {
      const result = mergeStates(local, remote);
      const captured = captures.get(local);
      if (captured) captures.set(result, captured);
      return result;
    },
    apply: (value) => {
      const incoming = parseState(value, Date.now() + MAX_CLOCK_AHEAD_MS);
      return serial(async () => {
        await load();
        const staged = pending ? pendingState(pending, await capture()) : null;
        pending = await applyState(staged ? mergeStates(staged, incoming) : incoming, captures.get(value));
      });
    },
    parts: {
      list: listParts,
      read: readPart,
      has: async (id) => { try { return (await readPart(id)) !== null; } catch { return false; } },
      write: async (id, bytes) => {
        await writePart(id, bytes);
        await serial(async () => {
          await load();
          if (pending) pending = await applyState(pending.value, pending.expected);
        });
      },
    },
    subscribe: (onChange) => subscribeNoteChanges((change) => { if (change.origin === "local") onChange(); }),
  };
}
