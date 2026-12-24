import { acknowledgeFolder } from "./__tests__/checkpointFixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVault } from "@tik-choco/mistvault";
import { MemoryProvider } from "@tik-choco/mistvault/testing";

const blobs = vi.hoisted(() => ({ values: new Map<string, Uint8Array>(), serial: 0, add: vi.fn(), get: vi.fn() }));
vi.mock("@tik-choco/mistlib-web", () => ({ storage_add: blobs.add, storage_get: blobs.get }));
vi.mock("../mistNode", () => ({ ensureMistNode: vi.fn(async () => ({})) }));

import { createFolder, deleteFolder, deleteNote, joinFolder, listFolders, listNotes, loadNote, renameFolder, restoreFolder,
  restoreNote, saveNote, setFolderRoom, setNoteFavorite, setNoteFolder } from "../mistlib";
import { listVersions, loadVersion } from "../noteHistory";
import { notifyNoteChange, subscribeNoteChanges } from "../noteChanges";
import { createFolderVaultAdapter, createVaultAdapter, type VaultNote, type VaultState } from "./adapter";
import { BASELINE_KEY, MAX_CLOCK_AHEAD_MS, nextTimestamp, TOMBSTONES_KEY, TOMBSTONE_RETENTION_MS } from "./metadata";
import { writeStores } from "./storage";

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  failNextKey: string | null = null;
  get length(): number { return this.values.size; }
  clear(): void { this.values.clear(); }
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string): void { this.values.delete(key); }
  setItem(key: string, value: string): void {
    if (this.failNextKey === key) { this.failNextKey = null; throw new Error("quota"); }
    this.values.set(key, String(value));
  }
}

const now = Date.UTC(2026, 10, 14);
let storage: MemoryStorage;

function storeBlob(bytes: Uint8Array): string {
  const cid = `cid-${++blobs.serial}`;
  blobs.values.set(cid, new Uint8Array(bytes));
  return cid;
}

function note(id: string, updatedAt: number, markdown = id): VaultNote {
  return { id, title: id, markdown, folderId: null, favorite: false, updatedAt, history: [] };
}

function state(notes: VaultNote[] = []): VaultState {
  return { schema: "tc-note/vault/1", notes, folders: [], tombstones: { notes: {}, folders: {} } };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  storage = new MemoryStorage();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", new EventTarget());
  blobs.values.clear();
  blobs.serial = 0;
  blobs.add.mockReset().mockImplementation(async (_name: string, bytes: Uint8Array) => storeBlob(bytes));
  blobs.get.mockReset().mockImplementation(async (cid: string) => {
    const value = blobs.values.get(cid);
    if (!value) throw new Error(`Missing blob ${cid}`);
    return new Uint8Array(value);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("vault adapter", () => {
  it("round-trips notes, embedded files, folders and recoverable history into the real stores", async () => {
    const folder = createFolder("Work");
    const adapter = createFolderVaultAdapter(folder.roomId!);
    setFolderRoom(folder.id, folder.roomId!);
    await saveNote("n1", "First", "earlier");
    vi.setSystemTime(now + 10);
    await saveNote("n1", "First", "![pic](data:image/png;base64,YWJj)");
    setNoteFolder("n1", folder.id);
    setNoteFavorite("n1", true);
    const snapshot = await adapter.snapshot();
    expect(snapshot.notes[0].history.map((version) => version.markdown)).toEqual([
      "![pic](data:image/png;base64,YWJj)", "earlier",
    ]);
    expect(adapter.parts!.list(snapshot)).toEqual([]);
    const parsed = adapter.parse(JSON.parse(JSON.stringify(snapshot)));
    for (const key of ["tc-note:index", "tc-note:folders", "tc-note:history", "tc-note:vault-tombstones-v1"]) {
      storage.removeItem(key);
    }
    joinFolder(folder.roomId!, "Joined folder");
    await adapter.apply(parsed);
    expect(await adapter.snapshot()).toEqual(parsed);
    expect(await loadNote("n1")).toBe("![pic](data:image/png;base64,YWJj)");
    expect(listNotes()[0]).toMatchObject({ title: "First", folderId: folder.id, favorite: true });
    expect(listFolders()[0]).toMatchObject({ id: folder.id, name: "Work" });
    expect(listFolders()[0]).toMatchObject({ roomId: folder.roomId, shared: true });
    const versions = listVersions("n1");
    expect(await Promise.all(versions.map((version) => loadVersion(version.cid)))).toEqual([
      "![pic](data:image/png;base64,YWJj)", "earlier",
    ]);
  });

  it("merges disjoint edits commutatively and resolves equal-time conflicts deterministically", () => {
    const adapter = createVaultAdapter();
    const left = state([note("a", now), note("shared", now, "left")]);
    const right = state([note("b", now), note("shared", now, "right")]);
    const merged = adapter.merge(left, right);
    expect(merged).toEqual(adapter.merge(right, left));
    expect(merged.notes.map((entry) => entry.id)).toEqual(["a", "b", "shared"]);
    expect(merged.notes.find((entry) => entry.id === "shared")?.markdown).toBe("right");
    expect(adapter.merge(merged, merged)).toEqual(merged);
  });

  it("selects the newer note and folder, including metadata-only changes", async () => {
    const adapter = createVaultAdapter();
    const folder = createFolder("Before");
    await acknowledgeFolder(folder.roomId!);
    await saveNote("n", "Title", "body");
    const before = await adapter.snapshot();
    setNoteFavorite("n", true);
    setNoteFolder("n", folder.id);
    renameFolder(folder.id, "After");
    const after = await adapter.snapshot();
    expect(after.notes).toEqual([]);
    expect((await createFolderVaultAdapter(folder.roomId!).snapshot()).notes[0].updatedAt)
      .toBeGreaterThan(before.notes[0].updatedAt);
    expect(after.folders[0].updatedAt).toBeGreaterThan(before.folders[0].updatedAt);
    expect(adapter.merge(before, after)).toEqual(after);
    expect(adapter.merge(after, before)).toEqual(after);
  });

  it("keeps deletions over stale records, allows undo, and prunes old tombstones", async () => {
    const adapter = createVaultAdapter();
    await saveNote("n", "Title", "body");
    const folder = createFolder("Folder");
    await acknowledgeFolder(folder.roomId!);
    const old = await adapter.snapshot();
    const oldMeta = listNotes()[0];
    deleteNote("n");
    deleteFolder(folder.id);
    const deleted = await adapter.snapshot();
    expect(adapter.merge(deleted, old)).toEqual(deleted);
    expect(adapter.merge(old, deleted)).toEqual(deleted);
    restoreFolder(folder);
    restoreNote(oldMeta);
    const restored = await adapter.snapshot();
    expect(restored.notes[0].updatedAt).toBeGreaterThan(deleted.tombstones.notes.n);
    expect(restored.folders[0].updatedAt).toBeGreaterThan(deleted.tombstones.folders[folder.id]);
    expect(adapter.merge(deleted, restored)).toEqual(restored);
    const expired = state();
    expired.tombstones.notes.n = now - TOMBSTONE_RETENTION_MS - 1;
    const stale = state([note("n", now - TOMBSTONE_RETENTION_MS - 2)]);
    expect(adapter.merge(expired, stale)).toEqual(expired);
    expect(adapter.merge(expired, structuredClone(expired))).toEqual(expired);
  });

  it("removes expired tombstones from the persisted metadata during snapshot", async () => {
    const adapter = createVaultAdapter();
    await saveNote("n", "Title", "body");
    deleteNote("n");
    vi.setSystemTime(now + TOMBSTONE_RETENTION_MS + 10);
    expect((await adapter.snapshot()).tombstones.notes).toEqual({});
    expect(JSON.parse(storage.getItem("tc-note:vault-tombstones-v1")!).notes).toEqual({});
  });

  it("preserves the existing local collaboration room when restoring a folder", async () => {
    const adapter = createVaultAdapter();
    const folder = createFolder("Before");
    setFolderRoom(folder.id, "local-room");
    await acknowledgeFolder("local-room");
    const remote = await adapter.snapshot();
    remote.folders[0].name = "After";
    remote.folders[0].updatedAt++;
    await adapter.apply(remote);
    expect(listFolders()[0]).toMatchObject({ id: folder.id, name: "After", roomId: "local-room" });
  });

  it("timestamps reparented children and keeps legacy folders readable", async () => {
    const adapter = createVaultAdapter();
    storage.setItem("tc-note:folders", JSON.stringify([
      { id: "parent", name: "P", parentId: null }, { id: "child", name: "C", parentId: "parent" },
    ]));
    await saveNote("n", "Title", "body");
    setNoteFolder("n", "parent");
    const before = await adapter.snapshot();
    const noteBefore = listNotes()[0];
    expect(before.folders.find((folder) => folder.id === "child")?.updatedAt).toBe(now);
    for (const folder of listFolders()) await acknowledgeFolder(folder.roomId!);
    deleteFolder("parent");
    const after = await adapter.snapshot();
    expect(after.folders[0]).toMatchObject({ id: "child", parentId: null });
    expect(after.folders[0].updatedAt).toBeGreaterThan(0);
    expect(after.notes[0]).toMatchObject({ folderId: null });
    expect(before.notes).toEqual([expect.objectContaining({ id: "n", folderId: "parent", markdown: "body" })]);
    expect(after.notes[0].updatedAt).toBeGreaterThan(noteBefore.updatedAt);
  });

  it("rejects malformed, oversized, duplicate, or unexpected data", () => {
    const adapter = createVaultAdapter();
    const valid = state([note("a", now)]);
    const cases: unknown[] = [null, {}, { ...valid, schema: "wrong" }, { ...valid, extra: true },
      { ...valid, notes: [valid.notes[0], valid.notes[0]] },
      { ...valid, notes: [{ ...valid.notes[0], updatedAt: NaN }] },
      { ...valid, notes: [{ ...valid.notes[0], history: [{ at: -1, markdown: "" }] }] },
      { ...valid, notes: [{ ...valid.notes[0], markdown: "x".repeat(32 * 1024 * 1024 + 1) }] },
      { ...valid, tombstones: { notes: { a: -1 }, folders: {} } },
      { ...valid, folders: [{ id: "f", name: "name", parentId: null, updatedAt: 1, roomId: "secret" }] }];
    for (const value of cases) expect(() => adapter.parse(value)).toThrow();
  });

  it("rejects a merged collection that exceeds the checkpoint record limit", () => {
    const adapter = createVaultAdapter();
    const left = state(Array.from({ length: 5001 }, (_, index) => note(`a${index}`, now)));
    const right = state(Array.from({ length: 5001 }, (_, index) => note(`b${index}`, now)));
    expect(() => adapter.merge(left, right)).toThrow();
  });

  it("fails a snapshot if a referenced note version cannot be read", async () => {
    const adapter = createVaultAdapter();
    await saveNote("n", "Title", "body");
    blobs.values.clear();
    await expect(adapter.snapshot()).rejects.toThrow("Missing blob");
  });

  it("restores bodies lost on this device from a checkpoint of the same revision", async () => {
    const source = createVaultAdapter();
    const image = `![image](data:image/png;base64,${"YQ==".repeat(5000)})`;
    await saveNote("n", "Title", "dummy body");
    await saveNote("image", "Image", image);
    const checkpoint = JSON.parse(JSON.stringify(await source.snapshot()));
    const [part] = source.parts!.list(checkpoint);
    const bytes = await source.parts!.read(part.id);
    blobs.values.clear();

    // The same order as a restore in mistvault.
    const adapter = createVaultAdapter();
    const remote = adapter.parse(checkpoint);
    await adapter.apply(adapter.merge(await adapter.snapshot(), remote));
    expect(await loadNote("n")).toBe("dummy body");
    expect(await adapter.snapshot()).toEqual(checkpoint);
    await adapter.parts!.write(part.id, bytes!);
    expect(await loadNote("image")).toBe(image);
    expect(await adapter.snapshot()).toEqual(checkpoint);
    expect(listNotes()).toHaveLength(2);
  });

  it("does not wait for peers to send a lost body the checkpoint holds", async () => {
    await saveNote("n", "Title", "dummy body");
    const checkpoint = await createVaultAdapter().snapshot();
    blobs.get.mockImplementation(() => new Promise(() => {}));
    const adapter = createVaultAdapter();
    adapter.parse(checkpoint);
    const snapshot = adapter.snapshot();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await snapshot).toEqual(checkpoint);
  });

  it("does not replace a lost newer body with an older checkpoint", async () => {
    await saveNote("n", "Title", "older");
    const checkpoint = await createVaultAdapter().snapshot();
    vi.setSystemTime(now + 1000);
    await saveNote("n", "Title", "newer");
    blobs.values.clear();
    const adapter = createVaultAdapter();
    adapter.parse(checkpoint);
    await expect(adapter.snapshot()).rejects.toThrow("Missing blob");
  });

  it("includes folder sharing identifiers and display settings while excluding credentials", async () => {
    const adapter = createVaultAdapter();
    storage.setItem("tc-vault:settings-v1", JSON.stringify({ code: "private-vault-code" }));
    storage.setItem("tc-note:llm-settings", JSON.stringify({ apiKey: "private-api-key" }));
    storage.setItem("tc-note:app-settings", JSON.stringify({ theme: "dark", language: "en" }));
    const folder = createFolder("Personal");
    setFolderRoom(folder.id, "private-room");
    await acknowledgeFolder("private-room");
    await saveNote("n", "Title", "body");
    const snapshot = await adapter.snapshot();
    expect(snapshot.folders[0]).toMatchObject({ roomId: "private-room", shared: true });
    expect(snapshot.settings).toMatchObject({ theme: "dark", language: "en" });
    expect(JSON.stringify(snapshot)).not.toMatch(/private-vault-code|private-api-key|apiKey/);
  });

  it("signals local edits but not vault restores, including cross-tab restores", async () => {
    const adapter = createVaultAdapter();
    const changed = vi.fn();
    const refresh = vi.fn();
    const stop = adapter.subscribe(changed);
    const stopRefresh = subscribeNoteChanges(refresh);
    await saveNote("n", "Title", "local");
    expect(changed).toHaveBeenCalledTimes(1);
    const remote = state([note("remote", now + 100)]);
    await adapter.apply(remote);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith({ origin: "vault", external: false });
    const event = new Event("storage");
    Object.defineProperties(event, { key: { value: "tc-note:change-v1" },
      newValue: { value: JSON.stringify({ origin: "vault" }) } });
    window.dispatchEvent(event);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith({ origin: "vault", external: true });
    const localEvent = new Event("storage");
    Object.defineProperties(localEvent, { key: { value: "tc-note:change-v1" },
      newValue: { value: JSON.stringify({ origin: "local" }) } });
    window.dispatchEvent(localEvent);
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    stopRefresh();
    notifyNoteChange("local");
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("preserves local edits made while a restore is writing blobs", async () => {
    const adapter = createVaultAdapter();
    await saveNote("n", "Title", "initial");
    const initial = await adapter.snapshot();
    const remote = structuredClone(initial);
    remote.notes[0].markdown = "remote";
    remote.notes[0].updatedAt = now + 10;
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const writing = new Promise<void>((resolve) => { started = resolve; });
    blobs.add.mockImplementation(async (_name: string, bytes: Uint8Array) => {
      if (new TextDecoder().decode(bytes) === "remote") { started(); await gate; }
      return storeBlob(bytes);
    });
    const changed = vi.fn();
    const stop = adapter.subscribe(changed);
    const applying = Promise.resolve(adapter.apply(remote));
    await writing;
    vi.setSystemTime(now + 20);
    await saveNote("n", "Title", "local newer");
    release();
    await applying;
    expect(await loadNote("n")).toBe("local newer");
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
  });

  it("rolls back earlier index writes if restoring another store fails", async () => {
    const adapter = createVaultAdapter();
    await saveNote("n", "Title", "original");
    const before = await adapter.snapshot();
    const remote = structuredClone(before);
    remote.notes[0].markdown = "new";
    remote.notes[0].updatedAt += 10;
    remote.folders.push({ id: "f", name: "Folder", parentId: null, updatedAt: now, roomId: "test-room", shared: false });
    storage.failNextKey = "tc-note:folders";
    await expect(adapter.apply(remote)).rejects.toThrow("quota");
    expect(await adapter.snapshot()).toEqual(before);
  });

  it("restores an already written index when a later apply write fails", async () => {
    const adapter = createVaultAdapter();
    await saveNote("n", "T", "body");
    const before = await adapter.snapshot();
    const remote = structuredClone(before);
    remote.notes[0].title = "T".repeat(3000);
    remote.notes[0].updatedAt += 10;
    remote.folders.push({ id: "f", name: "F", parentId: null, updatedAt: now, roomId: "test-room", shared: false });
    const writes: string[] = [];
    const original = storage.setItem.bind(storage);
    storage.setItem = (key, value) => { writes.push(key); original(key, value); };
    storage.failNextKey = "tc-note:folders";
    await expect(adapter.apply(remote)).rejects.toThrow("quota");
    expect(writes.slice(0, 3)).toEqual(["tc-note:index", "tc-note:folders", "tc-note:index"]);
    expect(await adapter.snapshot()).toEqual(before);
  });

  it("persists the first migration baseline before merging and retains later history revisions", async () => {
    const cid = storeBlob(new TextEncoder().encode("legacy"));
    storage.setItem("tc-note:index", JSON.stringify([{ id: "n", title: "Legacy", cid,
      updatedAt: now - 1000, favorite: false, folderId: null }]));
    storage.setItem("tc-note:history", JSON.stringify({ n: [{ cid, at: now + 10, chars: 6 }] }));
    storage.setItem("tc-note:folders", JSON.stringify([{ id: "f", name: "Legacy", parentId: null }]));
    const adapter = createVaultAdapter();
    expect(JSON.parse(storage.getItem(BASELINE_KEY)!)).toBe(now);
    expect(listFolders()[0].updatedAt).toBe(now);
    expect((await adapter.snapshot()).notes[0].updatedAt).toBe(now + 10);
    vi.setSystemTime(now + 1000);
    const later = await createVaultAdapter().snapshot();
    expect(later.folders[0].updatedAt).toBe(now);
    expect(later.notes[0].updatedAt).toBe(now + 10);
  });

  it("retries metadata initialization before reading vault data if startup storage is unavailable", async () => {
    storage.failNextKey = BASELINE_KEY;
    const adapter = createVaultAdapter();
    expect(storage.getItem(BASELINE_KEY)).toBeNull();
    await adapter.snapshot();
    expect(JSON.parse(storage.getItem(BASELINE_KEY)!)).toBe(now);
  });

  it("restores other index entries when a single folder activity stamp exceeds the clock limit", async () => {
    const adapter = createVaultAdapter();
    const work = createFolder("Work");
    const home = createFolder("Home");
    await Promise.all([acknowledgeFolder(work.roomId!), acknowledgeFolder(home.roomId!)]);
    const index = await adapter.snapshot();
    const bad = index.folders.find(f => f.id === work.id)!;
    bad.contentAt = Number.MAX_SAFE_INTEGER;
    const good = index.folders.find(f => f.id === home.id)!;
    const parsed = adapter.parse(index);
    expect(parsed.folders.find(f => f.id === work.id)?.contentAt).toBe(now + MAX_CLOCK_AHEAD_MS);
    expect(parsed.folders.find(f => f.id === home.id)).toEqual(good);
    storage.clear();
    await adapter.apply(parsed);
    expect(listFolders().map(f => f.id).sort()).toEqual([work.id, home.id].sort());
  });

  it("rejects unsafe and far future clocks in every remote timestamp field", () => {
    const adapter = createVaultAdapter();
    for (const at of [-1, 1.1, NaN, Infinity, Number.MAX_SAFE_INTEGER, now + MAX_CLOCK_AHEAD_MS + 1]) {
      const cases = [state([note("n", at)]), state([{ ...note("n", now), history: [{ at, markdown: "v" }] }]),
        { ...state(), folders: [{ id: "f", name: "f", parentId: null, updatedAt: at }] },
        { ...state(), tombstones: { notes: { n: at }, folders: {} } },
        { ...state(), tombstones: { notes: {}, folders: { f: at } } }];
      for (const value of cases) expect(() => adapter.parse(value)).toThrow("timestamp");
    }
    expect(adapter.parse(state([note("n", now + MAX_CLOCK_AHEAD_MS)])).notes[0].updatedAt)
      .toBe(now + MAX_CLOCK_AHEAD_MS);
    expect(nextTimestamp(now + MAX_CLOCK_AHEAD_MS)).toBe(now + MAX_CLOCK_AHEAD_MS + 1);
    vi.setSystemTime(now - 100);
    expect(nextTimestamp(now)).toBe(now + 1);
  });

  it("advances local revisions beyond the latest restored child timestamp", async () => {
    const adapter = createVaultAdapter();
    const remote = state([{ ...note("n", now), history: [{ at: now + 100, markdown: "history" }] }]);
    expect(adapter.parse(remote).notes[0].updatedAt).toBe(now + 100);
    await adapter.apply(remote);
    setNoteFavorite("n", true);
    expect((await adapter.snapshot()).notes[0].updatedAt).toBe(now + 101);
    await saveNote("n", "Edited", "edited");
    expect((await adapter.snapshot()).notes[0].updatedAt).toBe(now + 102);
  });

  it("keeps a lower-clock local edit made after the merge snapshot", async () => {
    const adapter = createVaultAdapter();
    await saveNote("n", "Title", "initial");
    const local = await adapter.snapshot();
    const merged = adapter.merge(local, state([note("n", now + 1000, "remote"), note("other", now)]));
    vi.setSystemTime(now + 10);
    await saveNote("n", "Edited", "local after merge");
    await adapter.apply(merged);
    expect(await loadNote("n")).toBe("local after merge");
    expect(await loadNote("other")).toBe("other");
  });

  it("skips a concurrent lower-clock edit while applying an unrelated remote note", async () => {
    const adapter = createVaultAdapter();
    await saveNote("n", "Title", "initial");
    const remote = state([note("n", now + 1000, "remote"), note("other", now)]);
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const writing = new Promise<void>((resolve) => { started = resolve; });
    blobs.add.mockImplementation(async (_name: string, bytes: Uint8Array) => {
      if (new TextDecoder().decode(bytes) === "remote") { started(); await gate; }
      return storeBlob(bytes);
    });
    const applying = Promise.resolve(adapter.apply(remote));
    await writing;
    vi.setSystemTime(now + 10);
    await saveNote("n", "Edited", "local during restore");
    release();
    await applying;
    expect(await loadNote("n")).toBe("local during restore");
    expect(await loadNote("other")).toBe("other");
  });

  it("keeps a concurrent deletion and its local tombstone", async () => {
    const adapter = createVaultAdapter();
    await saveNote("n", "Title", "original");
    const local = await adapter.snapshot();
    const merged = adapter.merge(local, state([note("n", now + 1000, "remote")]));
    deleteNote("n");
    const tombstones = storage.getItem(TOMBSTONES_KEY);
    await adapter.apply(merged);
    expect(listNotes()).toEqual([]);
    expect(storage.getItem(TOMBSTONES_KEY)).toBe(tombstones);
  });

  it("does not drop existing tombstones when applying a later resurrection", async () => {
    const adapter = createVaultAdapter();
    await saveNote("n", "Title", "original");
    deleteNote("n");
    const tombstones = storage.getItem(TOMBSTONES_KEY);
    await adapter.apply(state([note("n", now + 1000, "restored")]));
    expect(await loadNote("n")).toBe("restored");
    expect(storage.getItem(TOMBSTONES_KEY)).toBe(tombstones);
  });

  it.each(["tc-note:index", TOMBSTONES_KEY])("rolls back note deletion if %s cannot be written", async (key) => {
    const adapter = createVaultAdapter();
    await saveNote("n", "Title", "original");
    const before = await adapter.snapshot();
    const changed = vi.fn();
    const stop = adapter.subscribe(changed);
    storage.failNextKey = key;
    expect(() => deleteNote("n")).toThrow("quota");
    expect(await adapter.snapshot()).toEqual(before);
    expect(changed).not.toHaveBeenCalled();
    stop();
  });

  it.each(["tc-note:index", TOMBSTONES_KEY])("rolls back folder removal and child reparenting if %s fails", async (key) => {
    const adapter = createVaultAdapter();
    const parent = createFolder("Parent");
    createFolder("Child", parent.id);
    await saveNote("n", "Title", "original");
    setNoteFolder("n", parent.id);
    const before = await adapter.snapshot();
    storage.failNextKey = key;
    expect(() => deleteFolder(parent.id)).toThrow("quota");
    expect(await adapter.snapshot()).toEqual(before);
  });

  it("retries a failed rollback key after the other originals have been restored", () => {
    storage.setItem("a", "small");
    storage.setItem("b", "original".repeat(10));
    const original = storage.setItem.bind(storage);
    let rollbackAttempts = 0;
    storage.setItem = (key, value) => {
      if (key === "c") throw new Error("quota");
      if (key === "b" && value.length > 20 && ++rollbackAttempts === 1) throw new Error("quota on rollback");
      original(key, value);
    };
    expect(() => writeStores({ a: "larger".repeat(10), b: "short", c: "fail" }, true)).toThrow("quota");
    expect(storage.getItem("a")).toBe("small");
    expect(storage.getItem("b")).toBe("original".repeat(10));
    expect(rollbackAttempts).toBe(2);
  });

  it("restores deduplicated current and history attachments after the main state arrives first", async () => {
    const adapter = createVaultAdapter();
    const url = `data:application/octet-stream;base64,${"YQ==".repeat(5000)}`;
    await saveNote("n", "Title", `[old](${url})`);
    await saveNote("n", "Title", "current text");
    await saveNote("other", "Other", `![image](${url})`);
    const checkpoint = await adapter.snapshot();
    const parts = adapter.parts!.list(checkpoint);
    expect(parts).toHaveLength(1);
    expect(JSON.stringify(checkpoint)).not.toContain(url);
    const bytes = await adapter.parts!.read(parts[0].id);
    expect(bytes!.byteLength).toBe(parts[0].size);
    storage.clear();
    const restored = createVaultAdapter();
    expect(await restored.parts!.has(parts[0].id)).toBe(false);
    await restored.apply(restored.parse(JSON.parse(JSON.stringify(checkpoint))));
    expect(listNotes()).toEqual([]);
    await restored.parts!.write(parts[0].id, bytes!);
    expect(await loadNote("n")).toBe("current text");
    expect(await loadNote("other")).toBe(`![image](${url})`);
    expect(await loadVersion(listVersions("n")[1].cid)).toBe(`[old](${url})`);
    expect(await restored.snapshot()).toEqual(checkpoint);
    await expect(restored.parts!.write(parts[0].id, new Uint8Array([1]))).rejects.toThrow("content");
  });

  it("preserves edits made while a restored attachment is still missing", async () => {
    const source = createVaultAdapter();
    const markdown = `[file](data:text/plain,${"a".repeat(17000)})`;
    await saveNote("n", "Remote", markdown);
    const checkpoint = await source.snapshot();
    const part = source.parts!.list(checkpoint)[0];
    const bytes = await source.parts!.read(part.id);
    storage.clear();
    const target = createVaultAdapter();
    await target.apply(checkpoint);
    await saveNote("n", "Local", "edited while downloading");
    await target.parts!.write(part.id, bytes!);
    expect(await loadNote("n")).toBe("edited while downloading");
  });

  it("retains pending notes across reloads and restores them when their parts arrive", async () => {
    const source = createVaultAdapter();
    const markdown = `[file](data:text/plain,${"a".repeat(17000)})`;
    await saveNote("n", "Remote", markdown);
    const checkpoint = await source.snapshot();
    const part = source.parts!.list(checkpoint)[0];
    const bytes = await source.parts!.read(part.id);
    storage.clear();
    await createVaultAdapter().apply(checkpoint);
    expect(listNotes()).toEqual([]);
    const reloaded = createVaultAdapter();
    expect(await reloaded.snapshot()).toEqual(checkpoint);
    expect(listNotes()).toEqual([]);
    const refresh = vi.fn();
    const changed = vi.fn();
    const stopRefresh = subscribeNoteChanges(refresh);
    const stopChanges = reloaded.subscribe(changed);
    await reloaded.parts!.write(part.id, bytes!);
    expect(await loadNote("n")).toBe(markdown);
    expect(storage.getItem("tc-note:vault-pending-v1")).toBeNull();
    expect(refresh).toHaveBeenCalledWith({ origin: "vault", external: false });
    expect(changed).not.toHaveBeenCalled();
    stopRefresh();
    stopChanges();
  });

  it("rolls back the main stores if pending attachment metadata cannot be saved", async () => {
    const source = createVaultAdapter();
    await saveNote("n", "Remote", `[file](data:text/plain,${"a".repeat(17000)})`);
    const checkpoint = await source.snapshot();
    storage.clear();
    const target = createVaultAdapter();
    const before = Array.from({ length: storage.length }, (_, i) => [storage.key(i)!, storage.getItem(storage.key(i)!)!]);
    storage.failNextKey = "tc-note:vault-pending-v1";
    await expect(target.apply(checkpoint)).rejects.toThrow("quota");
    expect(Array.from({ length: storage.length }, (_, i) => [storage.key(i)!, storage.getItem(storage.key(i)!)!])).toEqual(before);
  });

  it("does not read uploaded attachments again when a note changes", async () => {
    vi.useRealTimers();
    const adapter = createVaultAdapter();
    const read = vi.spyOn(adapter.parts, "read");
    await saveNote("n", "Title", `[file](data:text/plain,${"a".repeat(17000)})`);
    const provider = new MemoryProvider();
    const vault = createVault({ adapter, transport: provider, storage });
    vault.enable();
    provider.advertise();
    await vi.waitFor(async () => { await vault.saveNow(); expect(vault.getView().savedAt).toBeGreaterThan(0); });
    expect(read).toHaveBeenCalled();
    read.mockClear();
    const { lastSeq } = vault.getView();
    await saveNote("other", "Other", "text");
    await vault.saveNow();
    expect(vault.getView().lastSeq).toBeGreaterThan(lastSeq);
    expect(vault.getView().parts).toMatchObject({ stored: 1, omitted: 0 });
    expect(read).not.toHaveBeenCalled();
    vault.dispose();
  });

  it("round-trips literal placeholder-like text and old inline checkpoints", async () => {
    const adapter = createVaultAdapter();
    const markdown = `tc-note-part:v1:${"a".repeat(64)}:17000 tc-note-part:literal: hello`;
    await saveNote("n", "Title", markdown);
    const snapshot = await adapter.snapshot();
    expect(adapter.parts!.list(snapshot)).toEqual([]);
    storage.removeItem("tc-note:index");
    storage.removeItem("tc-note:history");
    await adapter.apply(adapter.parse(JSON.parse(JSON.stringify(snapshot))));
    expect(await loadNote("n")).toBe(markdown);
    const oldInline = `[file](data:text/plain,${"a".repeat(17000)})`;
    await adapter.apply(state([note("legacy", now + 10, oldInline)]));
    expect(await loadNote("legacy")).toBe(oldInline);
    await adapter.apply(state([note("legacy-literal", now + 10, markdown)]));
    expect(await loadNote("legacy-literal")).toBe(markdown);
  });

  it("extracts URLs by byte size and preserves their exact contents", async () => {
    const adapter = createVaultAdapter();
    const url = `data:text/plain,${"漢".repeat(6000)}tc-note-part:literal:tail`;
    const markdown = `[file](${url})`;
    await saveNote("n", "Title", markdown);
    const snapshot = await adapter.snapshot();
    const parts = adapter.parts!.list(snapshot);
    expect(parts).toHaveLength(1);
    expect(new TextDecoder().decode((await adapter.parts!.read(parts[0].id))!)).toBe(url);
    storage.removeItem("tc-note:index");
    storage.removeItem("tc-note:history");
    await adapter.apply(adapter.parse(JSON.parse(JSON.stringify(snapshot))));
    expect(await loadNote("n")).toBe(markdown);
  });

  it("reconstructs an unavailable local part from the original Markdown", async () => {
    const adapter = createVaultAdapter();
    await saveNote("n", "Title", `[file](data:text/plain,${"a".repeat(17000)})`);
    const snapshot = await adapter.snapshot();
    const part = adapter.parts!.list(snapshot)[0];
    blobs.values.delete(storage.getItem(`tc-note:vault-part:${part.id.slice(2)}`)!);
    expect(await adapter.parts!.has(part.id)).toBe(false);
    expect(await adapter.snapshot()).toEqual(snapshot);
    expect(await adapter.parts!.has(part.id)).toBe(true);
  });

  it("keeps normal saves working when older history metadata is damaged", async () => {
    storage.setItem("tc-note:history", "invalid");
    await saveNote("n", "Title", "body");
    expect(await loadNote("n")).toBe("body");
    expect(listVersions("n")).toHaveLength(1);
  });

  it("preserves a folder renamed while a remote note is being written", async () => {
    const adapter = createVaultAdapter();
    const folder = createFolder("Initial");
    const remote = state([note("n", now + 1000, "remote")]);
    remote.folders.push({ id: folder.id, name: "Remote", parentId: null, updatedAt: now + 1000 });
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const writing = new Promise<void>((resolve) => { started = resolve; });
    blobs.add.mockImplementation(async (_name: string, bytes: Uint8Array) => {
      started();
      await gate;
      return storeBlob(bytes);
    });
    const applying = Promise.resolve(adapter.apply(remote));
    await writing;
    renameFolder(folder.id, "Local rename");
    release();
    await applying;
    expect(listFolders()[0].name).toBe("Local rename");
    expect(await loadNote("n")).toBe("remote");
  });
});
