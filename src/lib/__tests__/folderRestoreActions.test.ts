import { createVault, deriveEscrowKeys, saveSettings } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { deleteFolder, joinFolder, listFolders, listNotes, loadNote, saveNote, setFolderRoom, setNoteFolder } from "../mistlib";
import { createVaultAdapter } from "../vault/adapter";
import { folderRestorePending } from "../vault/folderLifecycle";
import { createNoteScopeVaults } from "../vault/scopes";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_add: async (_name: string, bytes: Uint8Array) => {
    const cid = `blob-${blobs.size}`;
    blobs.set(cid, bytes.slice());
    return cid;
  },
  storage_get: async (cid: string) => {
    const bytes = blobs.get(cid);
    if (!bytes) throw new Error(`Missing blob ${cid}`);
    return bytes;
  },
}));
vi.mock("../mistNode", () => ({
  ensureMistNode: async () => {}, currentNodeId: () => "test", createSharedMistNode: vi.fn(),
}));

const code = "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa";
const oldRoom = "legacy-shared-folder";
const folderId = "reports";
const body = "Only the folder checkpoint has this report.";
const cleanups = new Set<() => void>();

afterEach(() => {
  for (const close of cleanups) close();
  blobs.clear();
  vi.unstubAllGlobals();
});

function setup() {
  const personalProvider = new MemoryProvider();
  const folderProvider = new MemoryProvider();

  function freshStorage() {
    const storage = memoryStorage();
    saveSettings({ v: 1, code, mode: "custom", room: "personal", rev: 1 }, storage);
    return storage;
  }

  function open(nodeId: string, storage = freshStorage()) {
    vi.stubGlobal("localStorage", storage);
    const scopes = createNoteScopeVaults({ nodeId, storage,
      transportFor: room => room === "personal" ? personalProvider : folderProvider });
    const stop = scopes.start();
    const index = createVault({ adapter: createVaultAdapter(), storage, transport: personalProvider });
    const close = () => { index.dispose(); stop(); cleanups.delete(close); };
    cleanups.add(close);
    return { scopes, index, close, storage };
  }

  async function backupFromLegacyDevice() {
    const storage = freshStorage();
    vi.stubGlobal("localStorage", storage);
    // The released local folder schema stored a base room ID without a shared flag.
    storage.setItem("tc-note:folders", JSON.stringify([{ id: folderId, name: "Reports", parentId: null, roomId: oldRoom }]));
    await saveNote("report", "Report", body);
    setNoteFolder("report", folderId);
    const writer = open("writer", storage);
    const scope = writer.scopes.get(oldRoom)!;
    expect(scope.receiveConfig({ mode: "custom", room: "folder-provider", rev: 2, by: "owner" }, "owner")).toBe(true);
    await scope.saveNow();
    expect(scope.getView().lastSeq).toBe(1);
    await writer.index.saveNow();
    expect(writer.index.getView().lastSeq).toBe(1);
    expect((await createVaultAdapter().snapshot()).notes).toEqual([]);
    writer.close();
  }

  return { open, folderProvider, backupFromLegacyDevice };
}

it.each(["Stop sharing", "Delete"] as const)("disables %s until the folder checkpoint has been restored", async action => {
  const { open, folderProvider, backupFromLegacyDevice } = setup();
  await backupFromLegacyDevice();
  folderProvider.online = false;
  const owner = open("second-owner");
  await owner.index.restoreNow();
  expect(listNotes()).toEqual([]);
  const scope = owner.scopes.get(oldRoom)!;
  const run = () => action === "Delete" ? deleteFolder(folderId) : setFolderRoom(folderId, null);
  expect(folderRestorePending(oldRoom)).toBe(true);
  run();
  expect(listFolders()).toMatchObject([{ roomId: oldRoom, shared: true }]);

  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const answer = folderProvider.answer.bind(folderProvider);
  vi.spyOn(folderProvider, "answer").mockImplementation(async (room, message) => {
    if (message.type === "escrow_get") await hold;
    return answer(room, message);
  });
  folderProvider.online = true;
  folderProvider.advertise();
  await vi.waitFor(() => expect(scope.getView().status).toBe("restoring"));
  expect(scope.getView().providerSeen).toBe(true);
  expect(folderRestorePending(oldRoom)).toBe(true);
  run();
  expect(listFolders()).toMatchObject([{ roomId: oldRoom }]);
  release();
  await scope.restoreNow();
  expect(await loadNote("report")).toBe(body);
  expect(folderRestorePending(oldRoom)).toBe(false);

  run();
  const newRoom = listFolders()[0]?.roomId;
  if (action === "Delete") {
    expect(listFolders()).toEqual([]);
    await owner.scopes.get(oldRoom)?.saveNow();
  } else {
    expect(newRoom).not.toBe(oldRoom);
    await owner.scopes.get(newRoom!)!.saveNow();
  }
  await owner.index.saveNow();
  owner.close();

  const fresh = open("fresh-owner");
  await fresh.index.restoreNow();
  if (action === "Delete") {
    expect(listFolders()).toEqual([]);
    expect(listNotes()).toMatchObject([{ id: "report", folderId: null }]);
  } else {
    expect(listFolders()).toMatchObject([{ roomId: newRoom, shared: false }]);
    await fresh.scopes.get(newRoom!)!.restoreNow();
  }
  expect(await loadNote("report")).toBe(body);
});

it("allows destructive folder actions offline when the vault is Off", () => {
  const { open } = setup();
  const owner = open("owner");
  owner.scopes.hint(oldRoom, "off");
  const folder = joinFolder(oldRoom, "Reports");
  expect(folderRestorePending(oldRoom)).toBe(false);
  const replacement = setFolderRoom(folder.id, null)[0].roomId!;
  expect(replacement).not.toBe(oldRoom);
  expect(owner.scopes.get(replacement)!.getView().config).toMatchObject({ mode: "off", by: "owner" });
  deleteFolder(folder.id);
  expect(listFolders()).toEqual([]);
});

it("keeps Delete and Stop sharing disabled until the legacy contents reach the folder checkpoint", async () => {
  const { open, folderProvider } = setup();
  const owner = open("owner");
  const index = createVaultAdapter();
  await index.apply({ schema: "tc-note/vault/1", notes: [{ id: "report", title: "Report", markdown: body,
    folderId, favorite: false, updatedAt: 20, history: [] }],
    folders: [{ id: folderId, name: "Reports", parentId: null, updatedAt: 20 }], tombstones: { notes: {}, folders: {} } });
  const source = listFolders()[0].roomId!;
  const scope = owner.scopes.get(source)!;
  expect(scope.configure("custom", "folder-provider")).toBe(false);
  expect(scope.receiveConfig({ mode: "custom", room: "folder-provider", rev: 2, by: "owner" }, "owner")).toBe(true);
  await scope.restoreNow();
  await owner.index.saveNow();
  expect((await index.snapshot()).notes[0].markdown).toBe(body);

  folderProvider.quota.add((await deriveEscrowKeys("tc-note", source)).slot);
  await scope.saveNow();
  expect(folderRestorePending(source)).toBe(true);
  expect(setFolderRoom(folderId, null)[0].roomId).toBe(source);
  expect(deleteFolder(folderId).folders[0].roomId).toBe(source);
  const during = await index.snapshot();
  expect(during.notes.map(n => n.markdown)).toEqual([body]);
  expect(during.folders[0]).not.toHaveProperty("roomId");

  folderProvider.quota.clear();
  await scope.saveNow();
  expect(folderRestorePending(source)).toBe(false);
  expect((await index.snapshot()).notes).toEqual([]);
  const dest = setFolderRoom(folderId, null)[0].roomId!;
  expect(dest).not.toBe(source);
  await owner.scopes.get(dest)!.saveNow();
  await owner.index.saveNow();
  owner.close();

  const fresh = open("fresh");
  await fresh.index.restoreNow();
  await fresh.scopes.get(dest)!.restoreNow();
  expect(await loadNote("report")).toBe(body);
});
