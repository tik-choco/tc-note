import { createVault, deriveEscrowKeys, EscrowClient, saveSettings } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { createFolder, joinFolder, listFolders, loadNote, renameFolder, saveNote, setFolderRoom, setNoteFolder } from "../mistlib";
import { createVaultAdapter } from "../vault/adapter";
import { createNoteScopeVaults } from "../vault/scopes";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_add: async (_name: string, bytes: Uint8Array) => {
    const cid = `note-${blobs.size}`;
    blobs.set(cid, bytes.slice());
    return cid;
  },
  storage_get: async (cid: string) => blobs.get(cid)!,
}));
vi.mock("../mistNode", () => ({
  ensureMistNode: async () => {}, currentNodeId: () => "self", createSharedMistNode: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

it("publishes the original folder until the replacement is backed up, including across restarts", async () => {
  const provider = new MemoryProvider();
  const personalRoom = "personal-backup";
  function device(nodeId: string, storage = memoryStorage()) {
    vi.stubGlobal("localStorage", storage);
    saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: personalRoom, rev: 1 }, storage);
    const scopes = createNoteScopeVaults({ nodeId, storage, transportFor: () => provider });
    const stop = scopes.start();
    const index = createVault({ adapter: createVaultAdapter(), storage, transport: provider });
    return { scopes, index, storage, stop: () => { index.dispose(); stop(); } };
  }

  const writer = device("writer");
  const checkpoint = async () => {
    const client = new EscrowClient(provider, personalRoom);
    try {
      expect(await client.waitForProvider(1000)).toBe(true);
      const head = await client.fetchLatest("tc-note", "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa");
      return createVaultAdapter().parse(JSON.parse(new TextDecoder().decode(head!.plaintext)), head!.head.schema);
    } finally { client.dispose(); }
  };
  let oldRoom = "";
  let folderId = "";
  let replacementRoom = "";
  try {
    const folder = createFolder("Shared drafts");
    folderId = folder.id;
    oldRoom = folder.roomId!;
    setFolderRoom(folder.id, oldRoom);
    await saveNote("draft", "Draft", "Backed-up content");
    setNoteFolder("draft", folder.id);
    await writer.scopes.get(oldRoom)!.saveNow();
    await writer.index.saveNow();
    const oldSlot = (await deriveEscrowKeys("tc-note", oldRoom)).slot;
    expect(provider.heads.has(oldSlot)).toBe(true);
    const original = await checkpoint();

    const deleteOldHead = writer.scopes.prepareDeleteOldHead(oldRoom);
    expect(deleteOldHead).toBeTypeOf("function");
    replacementRoom = setFolderRoom(folder.id, null).find(record => record.id === folder.id)!.roomId!;
    const replacementSlot = (await deriveEscrowKeys("tc-note", replacementRoom)).slot;
    provider.quota.add(replacementSlot);
    await deleteOldHead!();
    expect(provider.heads.has(oldSlot)).toBe(true);
    expect(provider.heads.has(replacementSlot)).toBe(false);
    renameFolder(folder.id, "Private drafts");
    await saveNote("draft", "Draft", "Local edit");
    await writer.index.saveNow();
    expect(writer.index.getView().lastSeq).toBe(2);
    const pending = await checkpoint();
    expect(pending.folders).toEqual(original.folders);
    expect(pending.notes).toEqual([]);
    expect(pending).not.toHaveProperty("pendingRotations");
    expect(JSON.stringify(pending)).not.toContain(replacementRoom);
    await writer.index.restoreNow();
    expect(listFolders()[0]).toMatchObject({ roomId: replacementRoom, name: "Private drafts" });
  } finally {
    writer.stop();
  }

  const formerStorage = memoryStorage();
  vi.stubGlobal("localStorage", formerStorage);
  const former = createNoteScopeVaults({ nodeId: "former-participant", storage: formerStorage, transportFor: () => provider });
  former.hint(oldRoom, "c:" + personalRoom);
  joinFolder(oldRoom, "Shared drafts");
  const leave = former.start();
  try {
    await former.get(oldRoom)!.restoreNow();
    await saveNote("draft", "Draft", "Later edit in the old room");
    await former.get(oldRoom)!.saveNow();
  } finally { leave(); }

  const reader = device("reader");
  try {
    await reader.index.restoreNow();
    expect(listFolders()).toMatchObject([{ name: "Shared drafts", roomId: oldRoom, shared: true }]);
    await reader.scopes.get(oldRoom)!.restoreNow();
    expect(await loadNote("draft")).toBe("Later edit in the old room");
  } finally { reader.stop(); }

  provider.quota.clear();
  const resumed = device("writer", writer.storage);
  try {
    await vi.waitFor(async () => expect((await createVaultAdapter().snapshot()).rotations).toBeDefined());
    await resumed.index.saveNow();
    const confirmed = await checkpoint();
    expect(confirmed.folders).toMatchObject([{ roomId: replacementRoom }]);
    expect(confirmed.rotations).toMatchObject([{ oldRoomId: oldRoom, newRoomId: replacementRoom }]);
    expect(confirmed).not.toHaveProperty("pendingRotations");
    expect(confirmed.notes).toEqual([]);
    const oldSlot = (await deriveEscrowKeys("tc-note", oldRoom)).slot;
    // A former participant has since written a different head.
    expect(provider.heads.has(oldSlot)).toBe(true);
  } finally {
    resumed.stop();
  }
  const fresh = device("fresh");
  try {
    await fresh.index.restoreNow();
    expect(listFolders()).toMatchObject([{ id: folderId, name: "Private drafts", roomId: replacementRoom }]);
    await fresh.scopes.get(replacementRoom)!.restoreNow();
    expect(await loadNote("draft")).toBe("Local edit");
  } finally { fresh.stop(); }
});

it("retires an unchanged old head after restart only when the index names the replacement", async () => {
  const provider = new MemoryProvider();
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  const code = "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa";
  saveSettings({ v: 1, code, mode: "custom", room: "personal", rev: 1 }, storage);
  const indexSlot = (await deriveEscrowKeys("tc-note", code)).slot;
  function open() {
    const scopes = createNoteScopeVaults({ nodeId: "owner", storage, transportFor: () => provider });
    const stop = scopes.start();
    const index = createVault({ adapter: createVaultAdapter(), storage, transport: provider });
    return { scopes, index, close: () => { index.dispose(); stop(); } };
  }
  const folder = createFolder("Shared");
  const old = folder.roomId!;
  const slot = (await deriveEscrowKeys("tc-note", old)).slot;
  const first = open();
  let release!: () => void;
  try {
    await first.scopes.get(old)!.saveNow();
    await first.index.saveNow();
    const retire = first.scopes.prepareDeleteOldHead(old)!;
    renameFolder(folder.id, "Renamed");
    let writing!: () => void;
    const started = new Promise<void>(resolve => { writing = resolve; });
    const hold = new Promise<void>(resolve => { release = resolve; });
    provider.beforePut = async m => {
      if (m.head.slot === indexSlot) { writing(); await hold; }
    };
    const stale = first.index.saveNow();
    await started;
    setFolderRoom(folder.id, null);
    await retire();
    release();
    await stale;
    expect(provider.heads.has(slot)).toBe(true);
  } finally { release?.(); first.close(); }

  const resumed = open();
  try {
    expect(() => joinFolder(old, "Revoked")).toThrow();
    expect(resumed.scopes.get(old)).toBeUndefined();
    await resumed.scopes.get(listFolders()[0].roomId!)!.restoreNow();
    await resumed.index.saveNow();
    const snapshot = await createVaultAdapter().snapshot();
    expect(snapshot.rotations).toMatchObject([{ oldRoomId: old }]);
    expect(resumed.index.getView().status).toBe("saved");
    await vi.waitFor(() => expect(provider.heads.has(slot)).toBe(false));
  } finally { resumed.close(); }
});
