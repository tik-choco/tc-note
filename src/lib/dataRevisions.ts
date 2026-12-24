// When each small per-device value was last edited, so that copies from several
// devices can be combined by the vault (see vault/dataState.ts).
import { nextTimestamp, validTimestamp } from "./vault/metadata";

export const REVISIONS_KEY = "tc-note:data-revisions";

const listeners = new Set<() => void>();

/** Edits made in this tab. Values restored from the vault are not reported. */
export function subscribeDataEdits(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyDataEdit(): void {
  for (const listener of [...listeners]) listener();
}

export function readRevisions(): Record<string, number> {
  let raw: unknown;
  try {
    raw = JSON.parse(localStorage.getItem(REVISIONS_KEY) ?? "{}");
  } catch {
    raw = null;
  }
  return raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, number] => validTimestamp(entry[1], Infinity)))
    : {};
}

export function recordRevisions(ids: readonly string[]): void {
  if (!ids.length) return;
  const revisions = readRevisions();
  const next = Object.fromEntries(ids.map(id => [id, nextTimestamp(Object.hasOwn(revisions, id) ? revisions[id] : 0)]));
  localStorage.setItem(REVISIONS_KEY, JSON.stringify({ ...revisions, ...next }));
}

/** Stores a value that has no `createLocalStore` of its own. Throws when storage is full. */
export function setRevisedItem(key: string, value: string): void {
  recordRevisions([key]);
  localStorage.setItem(key, value);
  notifyDataEdit();
}
