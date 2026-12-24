import { stableStringify, type VaultAdapter } from "@tik-choco/mistvault";
import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { readRevisions, REVISIONS_KEY, subscribeDataEdits } from "../dataRevisions";
import { FILES_KEY, FILE_TOMBSTONES_KEY, listFiles, patchFiles, readFileTombstones, type NoteFile } from "../noteFiles";
import { ensureMistNode } from "../mistNode";
import { reviewStore } from "../score/store";
import { studyStore } from "../study/store";
import { DATA_SCHEMA, emptyDataState, entryId, MAP_KEYS, mergeDataStates, mergeLiveReviews, mergeStudies, parseDataState,
  PART_SIZE, VALUE_KEYS, type DataState, type DataValue } from "./dataState";
import { MAX_CLOCK_AHEAD_MS, TOMBSTONE_RETENTION_MS } from "./metadata";
import { digest, dropPart, readPart, writePart } from "./parts";
import { writeStores } from "./storage";

const USER_KEY = "tc-note:collab-user";

function readMap(key: string): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    }
  } catch { /* An unreadable map shows as empty in the app too. */ }
  return {};
}

/** The "Guest 123" name every new device makes up must not replace a chosen one. */
function isGuestName(raw: string): boolean {
  try {
    return /\d{3}$/.test((JSON.parse(raw) as { name: string }).name);
  } catch {
    return true;
  }
}

function readValues(): DataValue[] {
  const revisions = readRevisions();
  const revision = (id: string) => Object.hasOwn(revisions, id) ? revisions[id] : 0;
  const values: DataValue[] = [];
  for (const key of VALUE_KEYS) {
    const value = localStorage.getItem(key);
    if (value === null || (key === USER_KEY && !revision(key) && isGuestName(value))) continue;
    values.push({ id: key, value, updatedAt: revision(key) });
  }
  for (const key of MAP_KEYS) {
    const map = readMap(key);
    for (const [entry, value] of Object.entries(map)) {
      values.push({ id: entryId(key, entry), value, updatedAt: revision(entryId(key, entry)) });
    }
    for (const [id, updatedAt] of Object.entries(revisions)) {
      if (id.startsWith(entryId(key, "")) && !Object.hasOwn(map, id.slice(key.length + 1)) &&
          updatedAt >= Date.now() - TOMBSTONE_RETENTION_MS) values.push({ id, value: null, updatedAt });
    }
  }
  return values;
}

/** The mist stores must be loaded. */
function readState(): DataState {
  const deletedFiles = Object.fromEntries(Object.entries(readFileTombstones())
    .filter(([, at]) => at >= Date.now() - TOMBSTONE_RETENTION_MS));
  const files = listFiles().map(({ id, name, type, size, folderId, createdAt, updatedAt = createdAt, parts = [] }) =>
    ({ id, name, type, size, folderId, createdAt, updatedAt, parts }));
  const raw: DataState = { schema: DATA_SCHEMA, files, deletedFiles, values: readValues(),
    reviews: reviewStore.get(), studies: studyStore.get() };
  // The same form a checkpoint has after a round trip, so equal data compares equal.
  const parsed = parseDataState(JSON.parse(JSON.stringify(raw)), Date.now() + MAX_CLOCK_AHEAD_MS);
  return mergeDataStates(parsed, emptyDataState());
}

const loadStores = () => Promise.all([reviewStore.load(), studyStore.load()]);

/** CIDs whose bytes were read in this session. */
const readable = new Set<string>();
const unreadable = new Set<string>();

async function readStored(cid: string): Promise<Uint8Array | null> {
  try {
    await ensureMistNode();
    const bytes = await storage_get(cid);
    readable.add(cid);
    unreadable.delete(cid);
    return bytes;
  } catch {
    readable.delete(cid);
    unreadable.add(cid);
    return null;
  }
}

const slice = (bytes: Uint8Array, index: number) => bytes.subarray(index * PART_SIZE, (index + 1) * PART_SIZE);

async function nameParts(): Promise<void> {
  for (const file of listFiles()) {
    if (file.parts?.length || !file.cid || unreadable.has(file.cid)) continue;
    const bytes = await readStored(file.cid);
    if (!bytes || bytes.byteLength !== file.size) continue;
    const parts: string[] = [];
    for (let i = 0; i * PART_SIZE < bytes.byteLength; i++) parts.push((await digest(slice(bytes, i))).slice(2));
    patchFiles(other => other.id === file.id ? { ...other, parts } : other);
  }
}

async function readFilePart(id: string): Promise<Uint8Array | null> {
  const hash = id.slice(2);
  const tried = new Set<string>();
  for (const file of listFiles()) {
    const index = file.parts?.indexOf(hash) ?? -1;
    if (index < 0 || !file.cid || tried.has(file.cid)) continue;
    tried.add(file.cid);
    const bytes = await readStored(file.cid);
    if (!bytes) continue;
    const part = slice(bytes, index);
    if (await digest(part) === id) return part;
    readable.delete(file.cid);
  }
  try {
    return await readPart(id);
  } catch {
    return null;
  }
}

function hasFilePart(id: string): boolean {
  return listFiles().some(file => readable.has(file.cid) && file.parts?.includes(id.slice(2)));
}

const sameParts = (a: NoteFile, b: NoteFile) => !!a.parts?.length && a.parts.join() === b.parts?.join();

/** Gives restored files their bytes back once every part has arrived. */
async function assembleFiles(fresh?: { id: string; bytes: Uint8Array }): Promise<void> {
  const waiting = () => listFiles().filter(file => file.parts?.length && !readable.has(file.cid) &&
    (!file.cid || unreadable.has(file.cid)));
  for (const file of waiting()) {
    // An identical file may have been completed in the meantime.
    if (!waiting().some(other => other.id === file.id)) continue;
    const bytes = new Uint8Array(file.size);
    let complete = true;
    for (const [index, hash] of file.parts!.entries()) {
      const part = fresh?.id === `f:${hash}` ? fresh.bytes : await readFilePart(`f:${hash}`);
      if (!part || part.byteLength !== slice(bytes, index).byteLength) { complete = false; break; }
      bytes.set(part, index * PART_SIZE);
    }
    if (!complete) continue;
    await ensureMistNode();
    const cid = await storage_add(file.name, bytes);
    readable.add(cid);
    unreadable.delete(cid);
    patchFiles(other => sameParts(other, file) && !readable.has(other.cid) ? { ...other, cid } : other);
    const needed = new Set(waiting().flatMap(other => other.parts!));
    if (file.parts!.length > 1) for (const hash of file.parts!) if (!needed.has(hash)) dropPart(`f:${hash}`);
  }
}

/** Replaces the localStorage side in one step. Not reported as an edit. */
function writeLocal(state: DataState): void {
  const existing = new Map(listFiles().map(file => [file.id, file]));
  const copies = new Map([...existing.values()].filter(file => file.cid && file.parts?.length).map(file => [file.parts!.join(), file.cid]));
  const files = state.files.map((file): NoteFile =>
    ({ ...file, cid: existing.get(file.id)?.cid || (copies.get(file.parts.join()) ?? "") }));
  const maps = new Map(MAP_KEYS.map(key => [key, {} as Record<string, string>]));
  const revisions = readRevisions();
  const updates: Record<string, string | null> = { [FILE_TOMBSTONES_KEY]: JSON.stringify(state.deletedFiles) };
  for (const { id, value, updatedAt } of state.values) {
    if (updatedAt) revisions[id] = updatedAt;
    const map = MAP_KEYS.find(key => id.startsWith(entryId(key, "")));
    if (!map) updates[id] = value;
    else if (value !== null) maps.get(map)![id.slice(map.length + 1)] = value;
  }
  if (files.length || existing.size) updates[FILES_KEY] = JSON.stringify(files);
  for (const [key, map] of maps) {
    if (Object.keys(map).length || localStorage.getItem(key) !== null) updates[key] = JSON.stringify(map);
  }
  updates[REVISIONS_KEY] = JSON.stringify(revisions);
  const changed = Object.keys(updates).filter(key => localStorage.getItem(key) !== updates[key]);
  writeStores(updates);
  if (typeof window === "undefined") return;
  // `storage` events only reach other tabs, but views in this one must refresh too.
  for (const key of changed) window.dispatchEvent(Object.assign(new Event("storage"), { key }));
}

export function createDataVaultAdapter() {
  return {
    app: "tc-note-data",
    schema: DATA_SCHEMA,
    async snapshot() {
      await loadStores();
      await nameParts();
      return readState();
    },
    parse: value => parseDataState(value, Date.now() + MAX_CLOCK_AHEAD_MS),
    merge: mergeDataStates,
    async apply(next) {
      await loadStores();
      // Merged again, because something may have been edited since the snapshot.
      const { deletedFiles, ...merged } = mergeDataStates(readState(), next);
      writeLocal({ ...merged, deletedFiles });
      await reviewStore.update(current => {
        const reviews = mergeLiveReviews(current, next.reviews, deletedFiles);
        return stableStringify(reviews) === stableStringify(current) ? current : reviews;
      });
      await studyStore.update(current => {
        const studies = mergeStudies(current, next.studies, deletedFiles);
        return stableStringify(studies) === stableStringify(current) ? current : studies;
      });
      await assembleFiles();
    },
    subscribe: subscribeDataEdits,
    parts: {
      // IDs are content hashes, so a part that is already uploaded need not be read again.
      immutable: true,
      list(state) {
        const parts = new Map<string, number>();
        for (const file of state.files) {
          file.parts.forEach((hash, i) => parts.set(`f:${hash}`, Math.min(PART_SIZE, file.size - i * PART_SIZE)));
        }
        return Array.from(parts, ([id, size]) => ({ id, size }));
      },
      read: readFilePart,
      has: async id => hasFilePart(id) || (await readFilePart(id)) !== null,
      async write(id, bytes) {
        if (await digest(bytes) !== id) throw new Error("Invalid file part content");
        const files = listFiles().filter(file => file.parts?.includes(id.slice(2)));
        if (files.some(file => file.parts!.length > 1)) await writePart(id, bytes);
        await assembleFiles({ id, bytes });
      },
    },
  } satisfies VaultAdapter<DataState>;
}
