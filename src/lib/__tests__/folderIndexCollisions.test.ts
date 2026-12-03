import { acknowledgeFolder } from "../vault/__tests__/checkpointFixture";
import { createVault, saveSettings } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { createFolder, listFolders, listNotes, loadNote, saveNote, setNoteFolder } from "../mistlib";
import { createFolderVaultAdapter, createVaultAdapter } from "../vault/adapter";
import { BASELINE_KEY } from "../vault/metadata";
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

it("moves local notes and child folders with a displaced room even when its metadata is newer", async () => {
  vi.stubGlobal("localStorage", memoryStorage());
  const folder = createFolder("Local");
  const child = createFolder("Child", folder.id);
  await saveNote("local", "Local", "Kept under the original room");
  setNoteFolder("local", folder.id);
  await saveNote("child-note", "Child note", "Child backup");
  setNoteFolder("child-note", child.id);
  await Promise.all([acknowledgeFolder(folder.roomId!), acknowledgeFolder(child.roomId!)]);
  const parentVault = createFolderVaultAdapter(folder.roomId!);
  const oldParent = await parentVault.snapshot();
  const index = createVaultAdapter();
  const local = await index.snapshot();
  const remote = { ...local, folders: local.folders.map(f => ({ ...f,
    roomId: f.id === folder.id ? "other-room" : "other-child", name: "Remote", updatedAt: f.updatedAt - 1,
    contentAt: f.contentAt! + 1000 })) };
  const merged = index.merge(local, remote);
  expect(merged).toEqual(index.merge(remote, local));
  const displaced = merged.folders.find(f => f.roomId === folder.roomId)!.id;
  expect(displaced).not.toBe(folder.id);
  expect(displaced).not.toContain(folder.roomId);
  expect(index.merge(merged, local)).toEqual(merged);
  await index.apply(merged);
  expect(listFolders().find(f => f.id === folder.id)?.roomId).toBe("other-room");
  const displacedChild = listFolders().find(f => f.roomId === child.roomId)!;
  expect(displacedChild.id).not.toBe(child.id);
  expect(displacedChild.parentId).toBe(displaced);
  expect(listNotes().find(n => n.id === "local")?.folderId).toBe(displaced);
  expect(await loadNote("local")).toBe("Kept under the original room");
  expect((await index.snapshot()).folders).toEqual(merged.folders);
  // The old parent checkpoint still uses the two IDs now held by the other device.
  await parentVault.apply(parentVault.merge(await parentVault.snapshot(), oldParent));
  expect((await parentVault.snapshot()).folders.map(f => f.id).sort()).toEqual([displaced, displacedChild.id].sort());
  expect(listNotes().find(n => n.id === "child-note")?.folderId).toBe(displacedChild.id);
});

it("recovers notes from both devices when two pre-upgrade copies of one folder migrate", async () => {
  const provider = new MemoryProvider();
  const folderId = "existing-folder";
  function freshStorage() {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: "personal-backup", rev: 1 }, storage);
    return storage;
  }
  async function legacyStorage(name: string, updatedAt: number, note: string, body: string) {
    const storage = freshStorage();
    storage.setItem(BASELINE_KEY, "100");
    storage.setItem("tc-note:folders", JSON.stringify([{ id: folderId, name, parentId: null, updatedAt }]));
    await saveNote(note, note, body);
    setNoteFolder(note, folderId);
    return storage;
  }
  function start(nodeId: string, storage: Storage) {
    vi.stubGlobal("localStorage", storage);
    const scopes = createNoteScopeVaults({ nodeId, storage, transportFor: () => provider });
    const stop = scopes.start();
    const index = createVault({ adapter: createVaultAdapter(), storage, transport: provider });
    return { scopes, index, stop: () => { index.dispose(); stop(); } };
  }

  // Both devices had the same folder before the upgrade. The second had
  // renamed its local copy, and each has a note the other hasn't yet restored.
  const firstStorage = await legacyStorage("Reports", 100, "first", "First device's note");
  const secondStorage = await legacyStorage("Renamed reports", 200, "second", "Second device's note");
  const first = start("first", firstStorage);
  let firstRoom: string;
  try {
    firstRoom = listFolders()[0].roomId!;
    await first.scopes.get(firstRoom)!.saveNow();
    expect(first.scopes.get(firstRoom)!.getView().lastSeq).toBe(1);
    await first.index.saveNow();
  } finally {
    first.stop();
  }

  const second = start("second", secondStorage);
  const secondRoom = listFolders()[0].roomId!;
  const expected = [
    { id: folderId, name: "Renamed reports", roomId: secondRoom },
    { id: expect.stringMatching(/^existing-folder~[a-f0-9]{32}$/), name: "Reports", roomId: firstRoom },
  ];
  try {
    await second.index.restoreNow();
    expect(listFolders()).toMatchObject(expected);
    await second.scopes.get(secondRoom)!.saveNow();
    await second.index.saveNow();
    expect(second.index.getView().lastSeq).toBeGreaterThan(1);
  } finally {
    second.stop();
  }

  const reader = start("reader", freshStorage());
  try {
    await reader.index.restoreNow();
    expect(listFolders()).toMatchObject(expected);
    for (const f of expected) await reader.scopes.get(f.roomId)!.restoreNow();
    expect(await loadNote("second")).toBe("Second device's note");
    expect(await loadNote("first")).toBe("First device's note");
    expect(Object.fromEntries(listNotes().map(n => [n.id, n.folderId]))).toEqual({ first: expected[1].id, second: folderId });
  } finally {
    reader.stop();
  }
});
