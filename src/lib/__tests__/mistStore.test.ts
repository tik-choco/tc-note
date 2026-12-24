import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMistStore } from "../mistStore";

const kv = vi.hoisted(() => ({
  data: new Map<string, Uint8Array>(),
  get: vi.fn<(key: string) => Promise<Uint8Array | undefined>>(),
  set: vi.fn<(key: string, data: Uint8Array) => Promise<void>>(),
}));
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_kv_get: kv.get, storage_kv_set: kv.set,
  storage_kv_delete: async (key: string) => { kv.data.delete(key); },
}));
vi.mock("../mistNode", () => ({ ensureMistNode: async () => {} }));

type Items = Record<string, number>;
const legacy = new Map<string, string>();
let key: string;
let next = 0;

const open = () => createMistStore<Items>(key, raw => (raw ?? {}) as Items, (stored, old) => ({ ...old, ...stored }));
const stored = () => open().load();

beforeEach(() => {
  key = `test:${next++}`;
  legacy.clear();
  kv.data.clear();
  kv.get.mockReset().mockImplementation(async name => kv.data.get(name));
  kv.set.mockReset().mockImplementation(async (name, data) => {
    if (data.length > 1_048_576) throw new Error("meta value exceeds 1048576 bytes");
    kv.data.set(name, data);
  });
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => legacy.get(name) ?? null,
    removeItem: (name: string) => legacy.delete(name),
  });
});

describe("mistlib store", () => {
  it("moves the localStorage value once and reads it back afterwards", async () => {
    legacy.set(key, JSON.stringify({ a: 1 }));
    expect(await open().load()).toEqual({ a: 1 });
    expect(legacy.has(key)).toBe(false);
    const writes = kv.set.mock.calls.length;
    expect(await stored()).toEqual({ a: 1 });
    expect(kv.set).toHaveBeenCalledTimes(writes);
  });

  it("keeps showing and storing the old copy until a write succeeds", async () => {
    legacy.set(key, JSON.stringify({ a: 1 }));
    kv.set.mockRejectedValueOnce(new Error("full"));
    const store = open();
    await expect(store.load()).rejects.toThrow("full");
    expect(store.get()).toEqual({ a: 1 });
    expect(legacy.has(key)).toBe(true);
    await store.update(items => ({ ...items, b: 2 }));
    expect(await stored()).toEqual({ a: 1, b: 2 });
    expect(legacy.has(key)).toBe(false);
  });

  it("keeps the old copy when the new one does not read back", async () => {
    legacy.set(key, JSON.stringify({ a: 1 }));
    kv.set.mockResolvedValueOnce();
    await expect(open().load()).rejects.toThrow("MIST_STORE_VERIFY_FAILED");
    expect(legacy.has(key)).toBe(true);
  });

  it("splits values over the KV size limit and drops the parts it replaced", async () => {
    const large = Object.fromEntries(Array.from({ length: 60_000 }, (_, i) => [`${"あ".repeat(10)}${i}`, i]));
    legacy.set(key, JSON.stringify(large));
    const store = open();
    await store.load();
    expect(await stored()).toEqual(large);
    expect(kv.data.size).toBe(4);
    await store.update(() => ({ a: 1 }));
    expect(await stored()).toEqual({ a: 1 });
    expect(kv.data.size).toBe(2);
  });

  it("keeps the previous value when a write stops halfway", async () => {
    const store = open();
    await store.update(() => ({ a: 1 }));
    kv.set.mockImplementationOnce(async (name, data) => { kv.data.set(name, data); }).mockRejectedValueOnce(new Error("full"));
    await expect(store.update(() => ({ b: 2 }))).rejects.toThrow("full");
    expect(await stored()).toEqual({ a: 1 });
    await store.update(items => ({ ...items, c: 3 }));
    expect(await stored()).toEqual({ a: 1, c: 3 });
  });

  it("never writes over data it could not read", async () => {
    await open().update(() => ({ a: 1 }));
    kv.set.mockClear();
    kv.get.mockRejectedValueOnce(new Error("busy"));
    const store = open();
    await expect(store.update(items => ({ ...items, b: 2 }))).rejects.toThrow("busy");
    expect(kv.set).not.toHaveBeenCalled();
    await store.update(items => ({ ...items, b: 2 }));
    expect(await stored()).toEqual({ a: 1, b: 2 });
  });

  it("leaves the shown value alone when saving fails", async () => {
    const store = open();
    await store.update(() => ({ a: 1 }));
    kv.set.mockRejectedValueOnce(new Error("full"));
    await expect(store.update(items => ({ ...items, b: 2 }))).rejects.toThrow("full");
    expect(store.get()).toEqual({ a: 1 });
  });

  it("combines updates from two tabs and shows them in both", async () => {
    const first = open();
    const second = open();
    await Promise.all([first.load(), second.load()]);
    await Promise.all([
      first.update(items => ({ ...items, a: 1 })),
      first.update(items => ({ ...items, b: 2 })),
    ]);
    await second.update(items => ({ ...items, c: 3 }));
    expect(await stored()).toEqual({ a: 1, b: 2, c: 3 });
    await vi.waitFor(() => expect(first.get()).toEqual({ a: 1, b: 2, c: 3 }));
  });
});
