// Everything the note checkpoint does not hold: files, reviews, study trees and
// small settings. It is a checkpoint of its own because older versions reject a
// note checkpoint with unknown fields, and because saving re-reads every file.
import { stableStringify } from "@tik-choco/mistvault";
import { mergeReviews, parseHistory, type ReviewHistory } from "../score/store";
import { parseEntries, studyRevision, type StudyEntries } from "../study/store";
import { id, object, string } from "./checkpoint";
import { compare } from "./merge";
import { clampIndexTime } from "./metadata";

export const DATA_SCHEMA = "tc-note/data/1";
/** Vault attachments are limited to just under 32 MiB, and files may be larger. */
export const PART_SIZE = 24 * 1024 * 1024;

const MAX_RECORDS = 50_000;
const MAX_VALUE = 100_000;

/** Values stored whole, as the raw localStorage text. */
export const VALUE_KEYS = ["tc-note:templates", "tc-note:show-dates", "tc-note:review-rubric", "tc-note:collab-user"];
/** JSON objects whose entries are edited, and so combined, one by one. */
export const MAP_KEYS = ["tc-note:note-icons", "tc-note:page-shares"];
export const entryId = (key: string, entry: string) => `${key}/${entry}`;

export interface DataFile {
  id: string;
  name: string;
  type: string;
  size: number;
  folderId: string | null;
  createdAt: number;
  updatedAt: number;
  /** SHA-256 of each PART_SIZE slice; empty while no device could read the file. */
  parts: string[];
}

export interface DataValue {
  id: string;
  /** null once removed */
  value: string | null;
  updatedAt: number;
}

export interface DataState {
  schema: typeof DATA_SCHEMA;
  files: DataFile[];
  deletedFiles: Record<string, number>;
  reviews: ReviewHistory;
  studies: StudyEntries;
  values: DataValue[];
}

export function emptyDataState(): DataState {
  return { schema: DATA_SCHEMA, files: [], deletedFiles: {}, reviews: {}, studies: {}, values: [] };
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > MAX_RECORDS) throw new Error("Invalid vault list");
  return value;
}

function unique<T extends { id: string }>(records: T[]): T[] {
  if (new Set(records.map(record => record.id)).size !== records.length) throw new Error("Duplicate vault id");
  return records;
}

export function parseDataState(value: unknown, ceiling: number): DataState {
  const root = object(value, ["schema", "files", "deletedFiles", "reviews", "studies", "values"]);
  if (root.schema !== DATA_SCHEMA) throw new Error("Unsupported vault schema");
  const files = list(root.files).map((raw): DataFile => {
    const file = object(raw, ["id", "name", "type", "size", "folderId", "createdAt", "updatedAt", "parts"]);
    const size = file.size as number;
    const parts = list(file.parts).map(part => string(part, 64));
    if (!Number.isSafeInteger(size) || size < 0 || parts.some(part => !/^[a-f0-9]{64}$/.test(part)) ||
        (parts.length && parts.length !== Math.ceil(size / PART_SIZE))) throw new Error("Invalid vault file");
    return { id: id(file.id), name: string(file.name, 4096), type: string(file.type, 4096), size,
      folderId: file.folderId === null ? null : id(file.folderId),
      createdAt: clampIndexTime(file.createdAt, ceiling), updatedAt: clampIndexTime(file.updatedAt, ceiling), parts };
  });
  const deleted = root.deletedFiles;
  if (!deleted || typeof deleted !== "object" || Array.isArray(deleted)) throw new Error("Invalid vault tombstones");
  const values = list(root.values).map((raw): DataValue => {
    const item = object(raw, ["id", "value", "updatedAt"]);
    const key = string(item.id, 1024);
    // Dropping what a newer version saved would delete it from the vault.
    if (!VALUE_KEYS.includes(key) && !MAP_KEYS.some(map => key.startsWith(entryId(map, "")))) throw new Error("Unsupported vault value");
    return { id: key, value: item.value === null ? null : string(item.value, MAX_VALUE), updatedAt: clampIndexTime(item.updatedAt, ceiling) };
  });
  return { schema: DATA_SCHEMA, files: unique(files), values: unique(values),
    deletedFiles: Object.fromEntries(Object.entries(deleted).map(([key, at]) => [id(key), clampIndexTime(at, ceiling)])),
    reviews: parseHistory(root.reviews), studies: parseEntries(root.studies) };
}

// Both devices must choose the same record, or they would keep overwriting each other.
function newer<T>(a: T, b: T, revision: (record: T) => number): T {
  const order = revision(a) - revision(b) || compare(stableStringify(a), stableStringify(b));
  return order < 0 ? b : a;
}

function newestById<T extends { id: string; updatedAt: number }>(records: T[]): T[] {
  const result = new Map<string, T>();
  for (const record of records) {
    const other = result.get(record.id);
    result.set(record.id, other ? newer(other, record, item => item.updatedAt) : record);
  }
  return [...result.values()].sort((a, b) => compare(a.id, b.id));
}

export function mergeStudies(a: StudyEntries, b: StudyEntries, deletedFiles: Record<string, number>): StudyEntries {
  const result = { ...a };
  for (const [fileId, entry] of Object.entries(b)) {
    result[fileId] = Object.hasOwn(a, fileId) ? newer(a[fileId], entry, studyRevision) : entry;
  }
  return Object.fromEntries(Object.entries(result).filter(([fileId]) => !Object.hasOwn(deletedFiles, fileId)));
}

export function mergeLiveReviews(a: ReviewHistory, b: ReviewHistory, deletedFiles: Record<string, number>): ReviewHistory {
  const live = (history: ReviewHistory) => Object.fromEntries(Object.entries(history)
    .filter(([ref]) => !ref.startsWith("file:") || !Object.hasOwn(deletedFiles, ref.slice(5))));
  return mergeReviews(live(a), live(b));
}

export function mergeDataStates(a: DataState, b: DataState): DataState {
  const parts = new Map([...a.files, ...b.files].filter(file => file.parts.length).map(file => [file.id, file.parts]));
  const deletedFiles: Record<string, number> = { ...a.deletedFiles };
  for (const [key, at] of Object.entries(b.deletedFiles)) {
    deletedFiles[key] = Math.max(at, Object.hasOwn(deletedFiles, key) ? deletedFiles[key] : 0);
  }
  const files = newestById([...a.files, ...b.files].map(file => ({ ...file, parts: parts.get(file.id) ?? [] }))).filter(file => {
    if (!Object.hasOwn(deletedFiles, file.id)) return true;
    if (deletedFiles[file.id] >= file.updatedAt) return false;
    delete deletedFiles[file.id];
    return true;
  });
  return { schema: DATA_SCHEMA, files, deletedFiles,
    reviews: mergeLiveReviews(a.reviews, b.reviews, deletedFiles),
    studies: mergeStudies(a.studies, b.studies, deletedFiles),
    values: newestById([...a.values, ...b.values]) };
}
