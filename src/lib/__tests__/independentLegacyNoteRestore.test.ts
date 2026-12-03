import { createVault, EscrowClient, saveSettings } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { listFolders, loadNote } from "../mistlib";
import { createFolderVaultAdapter, createVaultAdapter } from "../vault/adapter";
import { BASELINE_KEY } from "../vault/metadata";
import { createNoteScopeVaults } from "../vault/scopes";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_add: async (_name: string, bytes: Uint8Array) => {
    const cid = `restored-${blobs.size}`;
    blobs.set(cid, bytes.slice());
    return cid;
  },
  storage_get: async (cid: string) => blobs.get(cid)!,
}));
vi.mock("../mistNode", () => ({ ensureMistNode: async () => {}, currentNodeId: () => "self", createSharedMistNode: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("restores the newest revision of the same legacy note from two independently migrated devices", async () => {
  const provider = new MemoryProvider();
  const folderId = "legacy-folder";
  const noteId = "same-draft";
  function newStorage() {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: "personal", rev: 1 }, storage);
    return storage;
  }
  function legacyStorage(updatedAt: number, cid: string, markdown: string) {
    const storage = newStorage();
    storage.setItem(BASELINE_KEY, "100");
    storage.setItem("tc-note:folders", JSON.stringify([{ id: folderId, name: "Drafts", parentId: null, updatedAt: 100 }]));
    storage.setItem("tc-note:index", JSON.stringify([{ id: noteId, title: "Draft", cid, updatedAt, favorite: false, folderId }]));
    blobs.set(cid, new TextEncoder().encode(markdown));
    return storage;
  }
  const first = legacyStorage(100, "old-body", "older revision");
  const second = legacyStorage(200, "new-body", "edited before upgrading on the second device");
  async function upgrade(nodeId: string, storage: Storage) {
    vi.stubGlobal("localStorage", storage);
    const scopes = createNoteScopeVaults({ nodeId, storage, transportFor: () => provider });
    const close = scopes.start();
    const index = createVault({ adapter: createVaultAdapter(), storage, transport: provider });
    try {
      const room = listFolders()[0].roomId!;
      if (nodeId === "second") await index.restoreNow();
      await scopes.get(room)!.saveNow();
      expect(scopes.get(room)?.getView().lastSeq).toBe(1);
      await index.saveNow();
      expect(index.getView().lastSeq).toBeGreaterThan(0);
      return room;
    } finally { index.dispose(); close(); }
  }
  const oldRoom = await upgrade("first", first);
  const newRoom = await upgrade("second", second);
  expect(newRoom).not.toBe(oldRoom);

  const storage = newStorage();
  const index = createVault({ adapter: createVaultAdapter(), storage, transport: provider });
  const client = new EscrowClient(provider, "personal");
  try {
    await index.restoreNow();
    expect(listFolders().map(f => f.roomId)).toEqual(expect.arrayContaining([oldRoom, newRoom]));
    expect(await client.waitForProvider(1000)).toBe(true);
    async function restore(room: string, markdown: string) {
      const checkpoint = (await client.fetchLatest("tc-note", room))!;
      const adapter = createFolderVaultAdapter(room);
      const remote = adapter.parse(JSON.parse(new TextDecoder().decode(checkpoint.plaintext)), checkpoint.head.schema);
      expect(remote.notes).toContainEqual(expect.objectContaining({ id: noteId, markdown }));
      await adapter.apply(adapter.merge(await adapter.snapshot(), remote));
    }
    await restore(oldRoom, "older revision");
    expect(await loadNote(noteId)).toBe("older revision");
    await restore(newRoom, "edited before upgrading on the second device");
    expect(await loadNote(noteId)).toBe("edited before upgrading on the second device");
  } finally { client.dispose(); index.dispose(); }
});
