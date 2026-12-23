import { listNotes, loadNote, type NoteMeta } from "./mistlib";

const bodies = new Map<string, Promise<string>>();
const maxCachedBodies = 512;

function cachedBody(note: NoteMeta): Promise<string | undefined> {
  if (!note.cid) return Promise.resolve("");
  const { cid } = note;
  const cached = bodies.get(cid);
  if (cached) {
    bodies.delete(cid);
    bodies.set(cid, cached);
    return cached;
  }

  // loadNote reads by id, so a newer revision must never populate this CID.
  if (!listNotes().some(current => current.id === note.id && current.cid === cid)) return Promise.resolve(undefined);
  const pending = loadNote(note.id);
  bodies.set(cid, pending);
  if (bodies.size > maxCachedBodies) bodies.delete(bodies.keys().next().value!);
  void pending.catch(() => {
    if (bodies.get(cid) === pending) bodies.delete(cid);
  });
  return pending;
}

export async function readNoteBodies(notes: readonly NoteMeta[], signal: AbortSignal): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  for (const note of notes) {
    if (signal.aborted) break;
    try {
      const body = await cachedBody(note);
      if (body !== undefined && !signal.aborted) result.set(note.id, body);
    } catch {
      // An unavailable body can be retried on the next read.
    }
  }
  return result;
}
