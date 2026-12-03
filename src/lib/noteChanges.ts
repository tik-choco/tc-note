export type NoteChangeOrigin = "local" | "vault" | "folder-vault" | "sync";
export interface NoteChange {
  origin: NoteChangeOrigin;
  external: boolean;
}

const EVENT_KEY = "tc-note:change-v1";
const listeners = new Set<(change: NoteChange) => void>();
let serial = 0;

function dispatch(change: NoteChange): void {
  for (const listener of listeners) {
    try {
      listener(change);
    } catch (error) {
      console.warn("note change listener failed", error);
    }
  }
}

export function notifyNoteChange(origin: NoteChangeOrigin): void {
  dispatch({ origin, external: false });
  try {
    localStorage.setItem(EVENT_KEY, JSON.stringify({ origin, nonce: `${Date.now()}:${Math.random()}:${serial++}` }));
  } catch {
    // The same-tab notification still works if the cross-tab signal cannot be stored.
  }
}

export function subscribeNoteChanges(listener: (change: NoteChange) => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== EVENT_KEY || !event.newValue) return;
    try {
      const message = JSON.parse(event.newValue) as { origin?: unknown };
      if (message.origin === "local" || message.origin === "vault" || message.origin === "folder-vault" || message.origin === "sync") {
        listener({ origin: message.origin, external: true });
      }
    } catch {
      // Ignore malformed signals from other tabs.
    }
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}
