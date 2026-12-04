import { acknowledgeFolder } from "./__tests__/checkpointFixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVault, deriveAutoRoom, deriveEscrowKeys, derivePartKeys, EscrowClient, PART_SCHEMA,
  saveSettings, utf8 } from "@tik-choco/mistvault";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { saveAppSettings, loadAppSettings } from "../appSettings";
import { createFolder, deleteFolder, deleteNote, joinFolder, listFolders, listNotes, loadNote, saveNote, setFolderRoom, setNoteFolder } from "../mistlib";
import { listVersions } from "../noteHistory";
import { notifyNoteChange } from "../noteChanges";
import { createFolderVaultAdapter, createVaultAdapter, type VaultState } from "./adapter";
import { extractParts, references } from "./parts";
import { createNoteScopeVaults } from "./scopes";
import type { VaultCfgHandler } from "../folderSync";
import { BASELINE_KEY } from "./metadata";
import { deletedScopes } from "./folderLifecycle";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_add: async (_name: string, bytes: Uint8Array) => {
    const cid = `local-${blobs.size}`;
    blobs.set(cid, bytes.slice());
    return cid;
  },
  storage_get: async (cid: string) => {
    const bytes = blobs.get(cid);
    if (!bytes) throw new Error("Missing local blob");
    return bytes;
  },
}));
vi.mock("../mistNode", () => ({ ensureMistNode: async () => {}, currentNodeId: () => "self", createSharedMistNode: vi.fn() }));

const CODE = "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa";
const cleanups: Array<() => void> = [];
const provider = () => new MemoryProvider();

function freshDevice(escrowRoom: string) {
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  saveSettings({ v: 1, code: CODE, room: escrowRoom, mode: "custom", rev: 1 }, storage);
  return storage;
}

function binding() {
  const handlers = new Map<string, VaultCfgHandler>();
  return {
    handlers,
    isWriter: vi.fn((_room: string) => true),
    broadcastVaultCfg: vi.fn(),
    setVaultCfgHandler(room: string, handler: VaultCfgHandler) {
      handlers.set(room, handler);
      return () => { handlers.delete(room); };
    },
  };
}

function scopesFor(transport: MemoryProvider, realtime = binding()) {
  const scopes = createNoteScopeVaults({ nodeId: "self", storage: localStorage, transportFor: () => transport }, realtime);
  return { scopes, realtime };
}

beforeEach(() => {
  blobs.clear();
  vi.stubGlobal("localStorage", memoryStorage());
});

afterEach(() => {
  for (const stop of cleanups.splice(0).reverse()) stop();
  vi.unstubAllGlobals();
});

describe("folder vault integration", () => {
  it("starts and saves a local folder while the personal vault reports an unsupported schema", async () => {
    const room = "personal-provider";
    freshDevice(room);
    const transport = provider();
    const seed = new EscrowClient(transport, room);
    cleanups.push(() => seed.dispose());
    expect(await seed.waitForProvider(1000)).toBe(true);
    expect((await seed.saveCheckpoint("tc-note", CODE, utf8("{}"),
      { schema: "tc-note/vault/99", seq: 1, parent: null })).type).toBe("ack");
    const folder = createFolder("Local work");
    const personal = createVault({ adapter: createVaultAdapter(), storage: localStorage, transport });
    cleanups.push(() => personal.dispose());
    await personal.restoreNow();
    expect(personal.getView()).toMatchObject({ status: "error", error: "Unsupported vault schema" });

    const { scopes } = scopesFor(transport);
    cleanups.push(scopes.start());
    await saveNote("local", "Local", "Saved independently");
    setNoteFolder("local", folder.id);
    await scopes.get(folder.roomId!)!.saveNow();
    const saved = await seed.fetchLatest("tc-note", folder.roomId!);
    expect(JSON.parse(new TextDecoder().decode(saved!.plaintext)).notes).toMatchObject([{ markdown: "Saved independently" }]);
    expect(personal.getView()).toMatchObject({ status: "error", lastSeq: 0 });
  });

  it("restores custom and Auto folder vaults using only the personal index, with no realtime peer", async () => {
    const personalRoom = "index-provider";
    freshDevice(personalRoom);
    const personal = provider(), custom = provider(), auto = provider();
    const a = createFolder("Custom");
    const b = createFolder("Auto");
    const autoRoom = await deriveAutoRoom("tc-note", b.roomId!);
    const transports = new Map([[personalRoom, personal], ["custom-provider", custom], [autoRoom, auto]]);
    const start = (nodeId: string) => {
      const scopes = createNoteScopeVaults({ nodeId, storage: localStorage,
        transportFor: room => transports.get(room)! }, binding());
      const stop = scopes.start();
      const index = createVault({ adapter: createVaultAdapter(), storage: localStorage, transport: personal });
      const dispose = () => { index.dispose(); stop(); };
      cleanups.push(dispose);
      return { scopes, index, dispose };
    };
    for (const folder of [a, b]) {
      await saveNote(folder.name, folder.name, folder.name + " backup");
      setNoteFolder(folder.name, folder.id);
    }
    const writer = start("writer");
    const customScope = writer.scopes.get(a.roomId!)!;
    const autoScope = writer.scopes.get(b.roomId!)!;
    await Promise.all([customScope.restoreNow(), autoScope.restoreNow()]);
    customScope.configure("custom", "custom-provider");
    autoScope.configure("auto");
    await Promise.all([customScope.saveNow(), autoScope.saveNow()]);
    expect(customScope.getView().lastSeq).toBe(1);
    expect(autoScope.getView().lastSeq).toBe(1);
    await writer.index.saveNow();
    writer.dispose();
    cleanups.pop();

    freshDevice(personalRoom);
    const reader = start("reader");
    await reader.index.restoreNow();
    const restoredCustom = reader.scopes.get(a.roomId!)!;
    const restoredAuto = reader.scopes.get(b.roomId!)!;
    await Promise.all([restoredCustom.restoreNow(), restoredAuto.restoreNow()]);
    expect(restoredCustom.getView().config).toEqual(customScope.getView().config);
    expect(restoredAuto.getView().config).toEqual(autoScope.getView().config);
    expect(restoredAuto.getView().room).toBe(autoRoom);
    expect(await loadNote("Custom")).toBe("Custom backup");
    expect(await loadNote("Auto")).toBe("Auto backup");
  });

  it("merges folder configs by revision and author independently of folder metadata", async () => {
    const folder = createFolder("Folder");
    const index = createVaultAdapter();
    await acknowledgeFolder(folder.roomId!);
    const left = await index.snapshot();
    left.folders[0].cfg = { mode: "auto", room: "", rev: 8, by: "z" };
    const right = structuredClone(left);
    right.folders[0].name = "Renamed";
    right.folders[0].updatedAt++;
    delete right.folders[0].createdAt;
    right.folders[0].cfg = { mode: "custom", room: "alternate-provider", rev: 8, by: "a" };
    const merged = index.merge(left, right);
    expect(merged).toEqual(index.merge(right, left));
    expect(merged.folders[0]).toMatchObject({ id: folder.id, name: "Renamed", createdAt: folder.createdAt, cfg: left.folders[0].cfg });
    right.folders[0].cfg.rev++;
    expect(index.merge(left, right).folders[0].cfg).toEqual(right.folders[0].cfg);
  });

  it("collapses matching index rooms on both devices and repoints notes and children", async () => {
    const roomId = "same-room";
    const left = freshDevice("personal-room");
    const a = joinFolder(roomId, "First");
    const child = createFolder("Child", a.id);
    await saveNote("a", "A", "first");
    setNoteFolder("a", a.id);
    await Promise.all([acknowledgeFolder(roomId), acknowledgeFolder(child.roomId!)]);
    const before = await createVaultAdapter().snapshot();

    const right = freshDevice("personal-room");
    const b = joinFolder(roomId, "Second");
    await saveNote("b", "B", "second");
    setNoteFolder("b", b.id);
    await acknowledgeFolder(roomId);
    const after = await createVaultAdapter().snapshot();
    expect(a.createdAt).toBeLessThanOrEqual(b.createdAt!);
    const winner = a.createdAt === b.createdAt && b.id < a.id ? b.id : a.id;
    const adapter = createVaultAdapter();
    const merged = adapter.merge(before, after);
    expect(merged).toEqual(adapter.merge(after, before));
    expect(merged.folders.filter(f => f.roomId === roomId).map(f => f.id)).toEqual([winner]);
    for (const [storage, noteId, body] of [[left, "a", "first"], [right, "b", "second"]] as const) {
      vi.stubGlobal("localStorage", storage);
      await createVaultAdapter().apply(merged);
      expect(listFolders().filter(f => f.roomId === roomId).map(f => f.id)).toEqual([winner]);
      expect(listFolders().find(f => f.id === child.id)?.parentId).toBe(winner);
      expect(listNotes()).toMatchObject([{ id: noteId, folderId: winner }]);
      expect(await loadNote(noteId)).toBe(body);
    }
  });

  it("keeps both folders' local notes when joining a room already present on this device", async () => {
    const a = createFolder("First");
    const b = createFolder("Second");
    for (const folder of [a, b]) {
      await saveNote(folder.id, folder.name, folder.name);
      setNoteFolder(folder.id, folder.id);
    }
    const folders = setFolderRoom(b.id, a.roomId!);
    const winner = a.createdAt === b.createdAt && b.id < a.id ? b.id : a.id;
    expect(folders).toMatchObject([{ id: winner, roomId: a.roomId }]);
    expect(listNotes()).toHaveLength(2);
    expect(listNotes().every(note => note.folderId === winner)).toBe(true);
  });

  it("keeps child-detach and repeated rotations over an arbitrarily newer stale index", async () => {
    const local = freshDevice("index-provider");
    const parent = createFolder("Parent");
    const child = createFolder("Child", parent.id);
    setFolderRoom(child.id, child.roomId!);
    const adapter = createVaultAdapter();
    await Promise.all([acknowledgeFolder(parent.roomId!), acknowledgeFolder(child.roomId!)]);
    const stale = await adapter.snapshot();
    const first = setFolderRoom(child.id, null).find(f => f.id === child.id)!;
    const latest = setFolderRoom(child.id, null).find(f => f.id === child.id)!;
    expect((await adapter.snapshot()).folders).toEqual(stale.folders);
    const managed = scopesFor(provider()).scopes;
    const stop = managed.start();
    await managed.get(latest.roomId!)!.saveNow();
    const rotated = await adapter.snapshot();
    stop();
    const old = stale.folders.find(f => f.id === child.id)!;
    old.updatedAt += 100000;
    const merged = adapter.merge(stale, rotated);
    expect(merged).toEqual(adapter.merge(rotated, stale));
    expect(merged.rotations).toEqual(expect.arrayContaining([
      expect.objectContaining({ oldRoomId: child.roomId, newRoomId: first.roomId }),
      expect.objectContaining({ oldRoomId: first.roomId, newRoomId: latest.roomId }),
    ]));
    expect(merged.folders.find(f => f.id === child.id)).toMatchObject({ roomId: latest.roomId, parentId: null, shared: false });
    freshDevice("index-provider");
    await createVaultAdapter().apply(stale);
    await createVaultAdapter().apply(merged);
    await createVaultAdapter().apply(stale);
    expect(listFolders().find(f => f.id === child.id)).toMatchObject({ roomId: latest.roomId, parentId: null, shared: false });
    await createVaultAdapter().apply({ schema: "tc-note/vault/1", notes: [],
      folders: [{ id: child.id, name: old.name, parentId: parent.id, updatedAt: old.updatedAt }],
      tombstones: { folders: {}, notes: {} } });
    expect(listFolders().find(f => f.id === child.id)).toMatchObject({ roomId: latest.roomId, parentId: null, shared: false });
    vi.stubGlobal("localStorage", local);
    expect((await createFolderVaultAdapter(parent.roomId!).snapshot()).folders.map(f => f.id)).toEqual([parent.id]);
  });

  it("keeps a folder when a newer note edit is only represented by the compact index watermark", async () => {
    const first = freshDevice("personal-room");
    const folder = createFolder("Folder");
    await saveNote("n", "Note", "before");
    setNoteFolder("n", folder.id);
    await acknowledgeFolder(folder.roomId!);
    const second = freshDevice("personal-room");
    for (const key of ["tc-note:folders", "tc-note:index", "tc-note:history", BASELINE_KEY]) second.setItem(key, first.getItem(key)!);
    deleteFolder(folder.id);
    const at = deletedScopes()[0].at;
    const adapter = createVaultAdapter();
    const deleted = await adapter.snapshot();
    vi.stubGlobal("localStorage", first);
    const clock = vi.spyOn(Date, "now").mockReturnValue(at + 1000);
    try { await saveNote("n", "Note", "later"); } finally { clock.mockRestore(); }
    const later = await createVaultAdapter().snapshot();
    expect(later.notes).toEqual([]);
    expect(later.folders[0].updatedAt).toBeLessThan(at);
    expect(later.folders[0].contentAt).toBeGreaterThan(at);
    expect(adapter.merge(deleted, later).folders[0].id).toBe(folder.id);
    vi.stubGlobal("localStorage", second);
    await adapter.apply(later);
    expect(listFolders()).toMatchObject([{ id: folder.id }]);
    expect(listNotes()).toMatchObject([{ id: "n", folderId: folder.id }]);
  });

  it("restores a later edit from the provider after the deleting device acknowledged the tombstone and restarted", async () => {
    const transport = provider();
    const first = freshDevice("personal-room");
    const folder = createFolder("Folder");
    const room = folder.roomId!;
    await saveNote("n", "Note", "before");
    setNoteFolder("n", folder.id);
    const second = memoryStorage();
    for (let i = 0; i < first.length; i++) {
      const key = first.key(i)!;
      second.setItem(key, first.getItem(key)!);
    }
    const writer = scopesFor(transport).scopes;
    const stopWriter = writer.start();
    let at: number;
    let deletionSeq: number;
    try {
      await writer.get(room)!.saveNow();
      deleteFolder(folder.id);
      at = deletedScopes()[0].at;
      const index = createVault({ adapter: createVaultAdapter(), storage: first, transport });
      try { await index.saveNow(); } finally { index.dispose(); }
      await writer.get(room)?.saveNow();
      expect(writer.get(room)).toBeUndefined();
      deletionSeq = transport.heads.get((await deriveEscrowKeys("tc-note", room)).slot)!.seq;
    } finally { stopWriter(); }

    vi.stubGlobal("localStorage", second);
    const clock = vi.spyOn(Date, "now").mockReturnValue(at + 1000);
    try { await saveNote("n", "Note", "edited after deletion"); } finally { clock.mockRestore(); }
    const peer = scopesFor(transport).scopes;
    const stopPeer = peer.start();
    try {
      const scope = peer.get(room)!;
      await scope.saveNow();
      expect(scope.getView().lastSeq).toBe(deletionSeq + 1);
      expect(listNotes()[0].folderId).toBe(folder.id);
    } finally { stopPeer(); }

    vi.stubGlobal("localStorage", first);
    const reopened = scopesFor(transport).scopes;
    cleanups.push(reopened.start());
    await vi.waitFor(() => expect(listNotes()[0]?.folderId).toBe(folder.id));
    expect(await loadNote("n")).toBe("edited after deletion");
  });

  it("captures immediate children, scoped history and parts, then adopts the saved root by invite", async () => {
    const root = createFolder("Parent");
    const child = createFolder("Child", root.id);
    createFolder("Grandchild", child.id);
    const image = `![image](data:image/png;base64,${"A".repeat(20000)})`;
    await saveNote("parent-note", "Parent", image);
    setNoteFolder("parent-note", root.id);
    await saveNote("parent-note", "Parent", "current");
    await saveNote("child-note", "Child", "child body");
    setNoteFolder("child-note", child.id);
    const adapter = createFolderVaultAdapter(root.roomId!);
    const snapshot = adapter.parse(JSON.parse(JSON.stringify(await adapter.snapshot())));
    expect(snapshot.folders.map(folder => folder.id).sort()).toEqual([root.id, child.id].sort());
    expect(snapshot.notes.map(note => note.id)).toEqual(["parent-note"]);
    expect(adapter.parts!.list(snapshot)).toHaveLength(1);
    const part = adapter.parts!.list(snapshot)[0];
    const bytes = (await adapter.parts!.read(part.id))!;

    localStorage.clear();
    joinFolder(root.roomId!, "Temporary name");
    const target = createFolderVaultAdapter(root.roomId!);
    await target.apply(target.merge(await target.snapshot(), snapshot));
    expect(listNotes()).toHaveLength(0);
    await target.parts!.write(part.id, bytes);
    expect(await loadNote("parent-note")).toBe("current");
    expect(listVersions("parent-note")).toHaveLength(2);
    expect(listFolders()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: root.id, name: "Parent" }),
      expect.objectContaining({ id: child.id, parentId: root.id, roomId: child.roomId }),
    ]));
  });

  it("merges scoped edits and moves, retaining the old membership watermark", async () => {
    const root = createFolder("Source");
    const dest = createFolder("Destination");
    await saveNote("n", "Note", "old");
    setNoteFolder("n", root.id);
    const source = createFolderVaultAdapter(root.roomId!);
    const destination = createFolderVaultAdapter(dest.roomId!);
    const stale = await source.snapshot();
    const edit = structuredClone(stale);
    edit.notes[0].markdown = "remote edit";
    edit.notes[0].updatedAt++;
    expect(source.merge(stale, edit)).toEqual(source.merge(edit, stale));
    await source.apply(edit);
    expect(await loadNote("n")).toBe("remote edit");

    setNoteFolder("n", dest.id);
    expect((await source.snapshot()).notes[0].markdown).toBe("remote edit");
    await acknowledgeFolder(dest.roomId!);
    const departed = await source.snapshot();
    expect(departed.moves).toEqual({ n: dest.id });
    expect(source.merge(stale, departed)).toEqual(departed);
    expect(() => destination.parse(departed)).toThrow("Wrong folder vault");
    await source.apply(stale);
    expect(listNotes()[0].folderId).toBe(dest.id);
    deleteNote("n");
    expect((await destination.snapshot()).tombstones.notes.n).toBeGreaterThan(stale.notes[0].updatedAt);
    await source.apply(stale);
    expect(listNotes()).toEqual([]);

    localStorage.clear();
    joinFolder(root.roomId!, "Source");
    await createFolderVaultAdapter(root.roomId!).apply(departed);
    await createVaultAdapter().apply({
      schema: "tc-note/vault/1", notes: stale.notes, folders: [], tombstones: { folders: {}, notes: {} },
    });
    expect(listNotes()).toEqual([]);
  });

  it("keeps the original history through two moves and an obsolete in-flight save", async () => {
    const transport = provider();
    freshDevice("personal");
    const source = createFolder("Source");
    const middle = createFolder("First destination");
    const final = createFolder("Second destination");
    const { scopes } = scopesFor(transport);
    cleanups.push(scopes.start());
    await saveNote("draft", "Draft", "Version one");
    setNoteFolder("draft", source.id);
    await saveNote("draft", "Draft", "Version two");
    await scopes.get(source.roomId!)!.saveNow();
    const original = await createFolderVaultAdapter(source.roomId!).snapshot();
    await scopes.get(middle.roomId!)!.saveNow();
    const middleSlot = (await deriveEscrowKeys("tc-note", middle.roomId!)).slot;
    let release!: () => void;
    let writing!: () => void;
    const started = new Promise<void>(resolve => { writing = resolve; });
    const hold = new Promise<void>(resolve => { release = resolve; });
    transport.beforePut = async message => {
      if (message.head.slot === middleSlot) { writing(); await hold; }
    };
    setNoteFolder("draft", middle.id);
    const inFlight = scopes.get(middle.roomId!)!.saveNow();
    try {
      await started;
      setNoteFolder("draft", final.id);
      await saveNote("draft", "Draft", "Private revision");
    } finally { release(); await inFlight; }
    const adapter = createFolderVaultAdapter(source.roomId!);
    await scopes.get(source.roomId!)!.saveNow();
    const retained = await adapter.snapshot();
    expect(retained.notes).toEqual(original.notes);
    expect(retained.moves).toEqual({});
    await scopes.get(final.roomId!)!.saveNow();
    const departed = await adapter.snapshot();
    expect(departed.notes).toEqual([]);
    expect(departed.moves?.draft).toBe(middle.id);
  });

  it("restores a newer destination checkpoint while the source is offline", async () => {
    const transport = provider();
    freshDevice("move-provider");
    const source = createFolder("Source");
    const destination = createFolder("Destination");
    await saveNote("move", "Move", "before");
    setNoteFolder("move", source.id);
    const oldIndex = localStorage.getItem("tc-note:index")!;
    const oldHistory = localStorage.getItem("tc-note:history")!;
    const { scopes } = scopesFor(transport);
    const stop = scopes.start();
    cleanups.push(stop);
    const sourceVault = scopes.get(source.roomId!)!;
    const destinationVault = scopes.get(destination.roomId!)!;
    await saveNote("move", "Move", "after");
    setNoteFolder("move", destination.id);
    await destinationVault.saveNow();
    await sourceVault.saveNow();
    stop();
    cleanups.pop();

    const folderIndex = localStorage.getItem("tc-note:folders")!;
    const baseline = localStorage.getItem(BASELINE_KEY)!;
    freshDevice("move-provider");
    localStorage.setItem(BASELINE_KEY, baseline);
    localStorage.setItem("tc-note:folders", folderIndex);
    localStorage.setItem("tc-note:index", oldIndex);
    localStorage.setItem("tc-note:history", oldHistory);
    const reader = scopesFor(transport).scopes;
    // Hold the source's automatic startup so the destination sees the old location first.
    reader.hint(source.roomId!, "off");
    cleanups.push(reader.start());
    const restoredDestination = reader.get(destination.roomId!)!;
    await restoredDestination.restoreNow();
    expect(restoredDestination.getView().lastSeq).toBe(1);
    expect(listNotes()[0].folderId).toBe(destination.id);
    const restoredSource = reader.get(source.roomId!)!;
    expect(restoredSource.configure("custom", "move-provider")).toBe(true);
    await restoredSource.restoreNow();
    await vi.waitFor(() => expect(listNotes()[0]?.folderId).toBe(destination.id));
    expect(await loadNote("move")).toBe("after");
  }, 10000);

  it("migrates a signed v1 checkpoint and its old parts into folder slots, then restores from the v2 index", async () => {
    const transport = provider();
    const personalRoom = "personal-room";
    freshDevice(personalRoom);
    const image = `![image](data:image/png;base64,${"B".repeat(20000)})`;
    const compact = await extractParts(image);
    const part = references(compact)[0];
    const legacy: VaultState = {
      schema: "tc-note/vault/1",
      folders: [{ id: "legacy-folder", name: "Legacy folder", parentId: null, updatedAt: 10 }],
      notes: [{ id: "old", title: "Old", markdown: compact, encoding: "parts-v1",
        folderId: "legacy-folder", favorite: true, updatedAt: 10, history: [{ at: 10, markdown: compact }] }],
      tombstones: { folders: {}, notes: {} },
    };
    const seed = new EscrowClient(transport, personalRoom);
    cleanups.push(() => seed.dispose());
    expect(await seed.waitForProvider(1000)).toBe(true);
    const partKeys = await derivePartKeys("tc-note", CODE, part.id);
    const url = image.slice("![image](".length, -1);
    expect((await seed.saveWithKeys(partKeys, utf8(url), { schema: PART_SCHEMA, seq: 1, parent: null })).type).toBe("ack");
    expect((await seed.saveCheckpoint("tc-note", CODE, utf8(JSON.stringify(legacy)),
      { schema: legacy.schema, seq: 1, parent: null })).type).toBe("ack");
    freshDevice(personalRoom);

    const first = scopesFor(transport).scopes;
    const stopFirst = first.start();
    cleanups.push(stopFirst);
    const adapter = createVaultAdapter();
    const index = createVault({ adapter, storage: localStorage, transport });
    cleanups.push(() => index.dispose());
    await index.restoreNow();
    const folder = listFolders()[0];
    expect(folder).toMatchObject({ id: "legacy-folder", shared: false });
    expect(folder.roomId).toMatch(/^[a-f0-9-]{36}$/);
    expect(await loadNote("old")).toBe(image);
    expect(listVersions("old")).toHaveLength(1);
    const scope = first.get(folder.roomId!)!;
    await scope.saveNow();
    expect(scope.getView().room).toBe(personalRoom);
    expect(transport.heads.has((await deriveEscrowKeys("tc-note", folder.roomId!)).slot)).toBe(true);
    await index.saveNow();
    const migrated = await seed.fetchLatest("tc-note", CODE);
    expect(JSON.parse(new TextDecoder().decode(migrated!.plaintext))).toMatchObject({ schema: "tc-note/vault/2", notes: [] });
    await saveNote("unfiled", "Private", "unfiled body");
    saveAppSettings({ theme: "dark", language: "en" });
    await index.saveNow();
    const updated = await seed.fetchLatest("tc-note", CODE);
    const indexState = adapter.parse(JSON.parse(new TextDecoder().decode(updated!.plaintext)));
    expect(indexState.schema).toBe("tc-note/vault/2");
    expect(indexState.notes.map(note => note.id)).toEqual(["unfiled"]);
    expect(indexState.folders[0].roomId).toBe(folder.roomId);

    index.dispose();
    stopFirst();
    cleanups.splice(-2);
    freshDevice(personalRoom);
    const second = scopesFor(transport).scopes;
    cleanups.push(second.start());
    expect(second.get(folder.roomId!)).toBeUndefined();
    const restoredIndex = createVault({ adapter: createVaultAdapter(), storage: localStorage, transport });
    cleanups.push(() => restoredIndex.dispose());
    await restoredIndex.restoreNow();
    const restoredScope = second.get(folder.roomId!);
    expect(restoredScope).toBeDefined();
    await vi.waitFor(async () => expect(await loadNote("old")).toBe(image), { timeout: 5000 });
    expect(await loadNote("unfiled")).toBe("unfiled body");
    expect(loadAppSettings()).toEqual({ theme: "dark", language: "en" });
    expect(transport.failures).toEqual([]);
  }, 15000);

  it("isolates folder slots and config while sharing their provider room", async () => {
    const transport = provider();
    const storage = freshDevice("personal-room");
    saveSettings({ v: 1, code: CODE, room: "", mode: "auto", rev: 2 }, storage);
    const parent = createFolder("First");
    const other = createFolder("Other");
    const { scopes, realtime } = scopesFor(transport);
    cleanups.push(scopes.start());
    const firstVault = scopes.get(parent.roomId!)!;
    const otherVault = scopes.get(other.roomId!)!;
    const personal = await deriveAutoRoom("tc-vault", CODE);
    await vi.waitFor(() => {
      expect(scopes.rooms()).toEqual([personal]);
      expect(realtime.handlers.get(parent.roomId!)!.current()).toMatchObject({ mode: "custom", room: personal, by: "self" });
    });
    await saveNote("first", "First", "first body");
    setNoteFolder("first", parent.id);
    await saveNote("other", "Other", "other body");
    setNoteFolder("other", other.id);
    notifyNoteChange("sync");
    realtime.isWriter.mockImplementation(room => room !== other.roomId);
    await Promise.all([firstVault.saveNow(), otherVault.saveNow()]);
    expect(transport.heads.size).toBe(1);
    realtime.isWriter.mockReturnValue(true);
    await otherVault.saveNow();
    expect(transport.heads.size).toBe(2);
    expect(transport.join).toHaveBeenCalledTimes(1);

    const reader = new EscrowClient(transport, personal);
    cleanups.push(() => reader.dispose());
    expect(await reader.waitForProvider(1000)).toBe(true);
    for (const [folder, note] of [[parent, "first"], [other, "other"]] as const) {
      const copy = await reader.fetchLatest("tc-note", folder.roomId!);
      const snapshot = createFolderVaultAdapter(folder.roomId!).parse(JSON.parse(new TextDecoder().decode(copy!.plaintext)));
      expect(snapshot.notes.map(note => note.id)).toEqual([note]);
    }
    expect(firstVault.configure("off")).toBe(true);
    expect(realtime.broadcastVaultCfg).toHaveBeenCalledWith(parent.roomId!, expect.objectContaining({ mode: "off" }));
    expect(realtime.handlers.get(parent.roomId!)!.receive({ mode: "custom", room: "new-provider", rev: 5, by: "peer" }, "peer")).toBe(true);
    expect(firstVault.getView().config.room).toBe("new-provider");
    expect(otherVault.getView().room).toBe(personal);
    expect(realtime.isWriter).toHaveBeenCalledWith(other.roomId!);
  });

  it("rotates to a fresh slot and best-effort deletes the elected writer's old head", async () => {
    const transport = provider();
    freshDevice("rotation-provider");
    const folder = createFolder("Shared");
    const room = folder.roomId!;
    setFolderRoom(folder.id, room);
    const { scopes } = scopesFor(transport);
    cleanups.push(scopes.start());
    await saveNote("n", "Note", "kept");
    setNoteFolder("n", folder.id);
    await scopes.get(room)!.saveNow();
    const deletion = scopes.prepareDeleteOldHead(room);
    const rotated = setFolderRoom(folder.id, null)[0];
    expect(rotated.shared).toBe(false);
    expect(rotated.roomId).not.toBe(room);
    expect(scopes.get(room)).toBeUndefined();
    expect(deletion).toBeDefined();
    await deletion!();
    const oldSlot = (await deriveEscrowKeys("tc-note", room)).slot;
    expect(transport.heads.has(oldSlot)).toBe(true);
    const index = createVault({ adapter: createVaultAdapter(), storage: localStorage, transport });
    cleanups.push(() => index.dispose());
    await index.saveNow();
    await vi.waitFor(() => expect(transport.heads.has(oldSlot)).toBe(false));
    expect(transport.tombstones.has(oldSlot)).toBe(true);
    await scopes.get(rotated.roomId!)!.saveNow();
    expect(transport.heads.has((await deriveEscrowKeys("tc-note", rotated.roomId!)).slot)).toBe(true);
    expect(await loadNote("n")).toBe("kept");
  });
});
