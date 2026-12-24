// An observable value in mistlib's OPFS-backed KV storage, for device-local data
// that outgrows localStorage. Data saved by older versions moves over on load.
import { useEffect, useState } from "preact/hooks";
import { storage_kv_delete, storage_kv_get, storage_kv_set } from "@tik-choco/mistlib-web";
import { ensureMistNode } from "./mistNode";

// mistlib rejects KV values over 1 MiB, so the JSON is split over several keys.
const PART_BYTES = 1_000_000;

/** Stored under the store's key; names the parts that make up the current value. */
interface Head {
  slot: "a" | "b";
  parts: number;
}

export interface MistStore<T> {
  /** The last value seen; `parse(undefined)` until the first load. */
  get(): T;
  /** Rejects when storage cannot be read, and tries again on the next call. */
  load(): Promise<T>;
  /** Applies `change` to the stored value. Returning it unchanged skips the write. */
  update(change: (current: T) => T): Promise<void>;
  subscribe(listener: () => void): () => void;
  use(): T;
  /** True until the first load has succeeded or failed. */
  useLoading(): boolean;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * `parse` receives untrusted JSON (or undefined) and must return a valid value.
 * `merge` adds a localStorage value to a stored one: a tab still running an
 * older version can write there after the move.
 */
export function createMistStore<T>(key: string, parse: (raw: unknown) => T, merge: (stored: T, legacy: T) => T): MistStore<T> {
  const listeners = new Set<() => void>();
  let value = parse(undefined);
  let text: string | undefined;
  let head: Head | undefined;
  let settled = false;
  let loaded = false;
  let loading: Promise<T> | null = null;
  let channel: BroadcastChannel | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  function notify(): void {
    for (const listener of [...listeners]) listener();
  }

  // Every read-merge-write runs alone, within this tab and across tabs.
  function exclusive<R>(run: () => Promise<R>): Promise<R> {
    const locked = () => typeof navigator !== "undefined" && navigator.locks
      ? navigator.locks.request(key, run) as Promise<R>
      : run();
    const result = queue.then(locked);
    queue = result.catch(() => {});
    return result;
  }

  function readLegacy(): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  const partKey = (slot: Head["slot"], index: number) => `${key}:${slot}:${index}`;

  async function readText(): Promise<string | undefined> {
    const bytes = await storage_kv_get(key);
    head = bytes && JSON.parse(new TextDecoder().decode(bytes)) as Head;
    if (!head) return undefined;
    const decoder = new TextDecoder();
    let result = "";
    for (let i = 0; i < head.parts; i++) {
      const part = await storage_kv_get(partKey(head.slot, i));
      if (!part) return "";
      result += decoder.decode(part, { stream: true });
    }
    return result + decoder.decode();
  }

  // The current parts stay untouched until the head points to the new ones, so
  // an interrupted write leaves the previous value readable.
  async function write(next: T): Promise<void> {
    const nextText = JSON.stringify(next);
    const bytes = new TextEncoder().encode(nextText);
    const old = head;
    const nextHead: Head = { slot: old?.slot === "a" ? "b" : "a", parts: Math.ceil(bytes.length / PART_BYTES) };
    for (let i = 0; i < nextHead.parts; i++) {
      await storage_kv_set(partKey(nextHead.slot, i), bytes.slice(i * PART_BYTES, (i + 1) * PART_BYTES));
    }
    await storage_kv_set(key, new TextEncoder().encode(JSON.stringify(nextHead)));
    head = nextHead;
    text = nextText;
    value = next;
    channel?.postMessage(null);
    if (!old) return;
    for (let i = 0; i < old.parts; i++) await storage_kv_delete(partKey(old.slot, i)).catch(() => {});
  }

  async function read(): Promise<T> {
    await ensureMistNode();
    const stored = await readText();
    if (stored !== undefined && stored !== text) {
      text = stored;
      value = parse(parseJson(stored));
    }
    const legacy = readLegacy();
    if (legacy !== null) {
      const old = parse(parseJson(legacy));
      await write(stored === undefined ? old : merge(value, old));
      // The old copy goes only once the new one reads back intact.
      if (await readText() !== text) throw new Error("MIST_STORE_VERIFY_FAILED");
      if (readLegacy() === legacy) localStorage.removeItem(key);
    }
    loaded = true;
    return value;
  }

  function refresh(): Promise<T> {
    return exclusive(read).finally(() => {
      settled = true;
      notify();
    });
  }

  function load(): Promise<T> {
    if (loaded) return Promise.resolve(value);
    if (loading) return loading;
    if (!channel && typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(key);
      channel.onmessage = () => { refresh().catch(() => {}); };
    }
    // Data that has not moved yet stays visible even if mistlib cannot start.
    const legacy = readLegacy();
    if (legacy !== null && text === undefined) {
      value = parse(parseJson(legacy));
      notify();
    }
    loading = refresh().finally(() => { loading = null; });
    return loading;
  }

  async function update(change: (current: T) => T): Promise<void> {
    await load();
    await exclusive(async () => {
      const current = await read();
      const next = change(current);
      if (next !== current) await write(next);
    }).finally(notify);
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  function useSnapshot<S>(snapshot: () => S): S {
    const [current, setCurrent] = useState(snapshot);
    useEffect(() => {
      const sync = () => setCurrent(() => snapshot());
      const unsubscribe = subscribe(sync);
      load().catch((error) => console.warn(`Could not load ${key}`, error));
      sync();
      return unsubscribe;
    }, []);
    return current;
  }

  return {
    get: () => value,
    load,
    update,
    subscribe,
    use: () => useSnapshot(() => value),
    useLoading: () => useSnapshot(() => !settled),
  };
}
