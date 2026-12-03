import { writeStores } from "./storage";

export const TOMBSTONES_KEY = "tc-note:vault-tombstones-v1";
export const BASELINE_KEY = "tc-note:vault-baseline-v1";
export const MAX_CLOCK_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;
export const TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export interface Tombstones {
  notes: Record<string, number>;
  folders: Record<string, number>;
}

export function emptyTombstones(): Tombstones {
  return { notes: Object.create(null), folders: Object.create(null) };
}

export function readTombstones(): Tombstones {
  const raw = localStorage.getItem(TOMBSTONES_KEY);
  if (!raw) return emptyTombstones();
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid note tombstones");
  const candidate = value as Record<string, unknown>;
  const result = emptyTombstones();
  for (const kind of ["notes", "folders"] as const) {
    const entries = candidate[kind];
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw new Error("Invalid note tombstones");
    for (const [id, at] of Object.entries(entries)) {
      if (!id || id.length > 256 || !Number.isSafeInteger(at) || (at as number) < 0) {
        throw new Error("Invalid note tombstones");
      }
      result[kind][id] = at as number;
    }
  }
  return result;
}

export function nextTimestamp(...previous: number[]): number {
  // Callers pass revisions for the record being edited, never a store-wide clock.
  const last = Math.max(0, ...previous.filter((at) => Number.isSafeInteger(at) && at < Number.MAX_SAFE_INTEGER));
  return Math.max(Date.now(), last + 1);
}

export function clampIndexTime(value: unknown, ceiling: number): number {
  if (typeof value !== "number" || Number.isNaN(value)) return 0;
  return Math.min(Math.max(0, Math.floor(value)), ceiling, Number.MAX_SAFE_INTEGER);
}

export function validTimestamp(value: unknown, ceiling = Date.now() + MAX_CLOCK_AHEAD_MS): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= ceiling;
}

export function initializeMetadata(): number {
  const stored = localStorage.getItem(BASELINE_KEY);
  let baseline = Date.now();
  let first = true;
  try {
    const parsed: unknown = stored === null ? null : JSON.parse(stored);
    if (validTimestamp(parsed)) { baseline = parsed; first = false; }
  } catch { /* Reinitialize corrupt revision metadata. */ }
  const values: Record<string, string> = {};
  let history: Record<string, { at: number }[]> = Object.create(null);
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem("tc-note:history") ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) history = parsed as typeof history;
  } catch { /* Older damaged history must not prevent normal note edits. */ }
  for (const key of ["tc-note:index", "tc-note:folders"]) {
    const raw = localStorage.getItem(key);
    if (raw === null) continue;
    let records: { id: string; updatedAt?: number; roomId?: string; shared?: boolean }[];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;
      records = parsed;
    } catch { continue; }
    let changed = false;
    for (const record of records) {
      if (!record || typeof record !== "object") continue;
      const childTimes = key === "tc-note:index" && Object.hasOwn(history, record.id) && Array.isArray(history[record.id])
        ? history[record.id].map((entry) => entry?.at).filter((at) => validTimestamp(at)) : [];
      // A folder already carrying the scoped schema has a real LWW revision.
      // Rebasing it on first opening this device can outrank an offline deletion.
      const scopedFolder = key === "tc-note:folders" && record.roomId && typeof record.shared === "boolean" && validTimestamp(record.updatedAt);
      const initial = (first && !scopedFolder) || record.updatedAt === undefined;
      if (initial || childTimes.some((at) => at > record.updatedAt!)) {
        record.updatedAt = Math.max(initial ? baseline : 0,
          validTimestamp(record.updatedAt, initial ? Date.now() + MAX_CLOCK_AHEAD_MS : Infinity) ? record.updatedAt : 0, ...childTimes);
        changed = true;
      }
    }
    if (changed) values[key] = JSON.stringify(records);
  }
  if (first) values[BASELINE_KEY] = JSON.stringify(baseline);
  writeStores(values);
  return baseline;
}
