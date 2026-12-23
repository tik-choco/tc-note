// A tiny observable localStorage value, for device-local extras that must not
// widen the note index, vault or sync formats.
import { useEffect, useState } from "preact/hooks";

export interface LocalStore<T> {
  get(): T;
  set(next: T): void;
  update(change: (current: T) => T): void;
  subscribe(listener: () => void): () => void;
  use(): T;
}

/** `parse` receives untrusted JSON (or undefined) and must return a valid value. */
export function createLocalStore<T>(key: string, parse: (raw: unknown) => T): LocalStore<T> {
  const listeners = new Set<() => void>();
  let raw: string | null | undefined;
  let value: T;

  function get(): T {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(key);
    } catch {
      if (raw !== undefined) return value;
    }
    if (raw === undefined || stored !== raw) {
      raw = stored;
      let parsed: unknown;
      try {
        parsed = stored === null ? undefined : JSON.parse(stored);
      } catch {
        parsed = undefined;
      }
      value = parse(parsed);
    }
    return value;
  }

  /** Throws when the browser refuses to store the value, leaving it unchanged. */
  function set(next: T): void {
    const text = JSON.stringify(next);
    localStorage.setItem(key, text);
    raw = text;
    value = next;
    for (const listener of [...listeners]) listener();
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) listener();
    };
    if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(listener);
      if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
    };
  }

  function use(): T {
    const [current, setCurrent] = useState(get);
    useEffect(() => {
      const refresh = () => setCurrent(() => get());
      refresh();
      return subscribe(refresh);
    }, []);
    return current;
  }

  return { get, set, update: change => set(change(get())), subscribe, use };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
