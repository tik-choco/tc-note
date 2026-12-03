import { createVault, deriveEscrowKeys, saveSettings } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { createFolder, deleteFolder, listNotes, loadNote, saveNote, setNoteFolder } from "../mistlib";
import { createVaultAdapter } from "../vault/adapter";
import { createNoteScopeVaults } from "../vault/scopes";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_add: async (_name: string, bytes: Uint8Array) => {
    const cid = `blob-${blobs.size}`;
    blobs.set(cid, bytes.slice());
    return cid;
  },
  storage_get: async (cid: string) => blobs.get(cid)!,
}));
vi.mock("../mistNode", () => ({ ensureMistNode: async () => {}, currentNodeId: () => "self", createSharedMistNode: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("keeps notes recoverable when a folder deletion saves before its Unfiled notes", async () => {
  const provider = new MemoryProvider();
  const code = "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa";
  const slot = (await deriveEscrowKeys("tc-note", code)).slot;
  function open(nodeId: string) {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    saveSettings({ v: 1, code, mode: "custom", room: "personal", rev: 1 }, storage);
    const scopes = createNoteScopeVaults({ nodeId, storage, transportFor: () => provider });
    const stop = scopes.start();
    const index = createVault({ adapter: createVaultAdapter(), storage, transport: provider });
    return { scopes, index, close: () => { index.dispose(); stop(); } };
  }

  const writer = open("writer");
  const folder = createFolder("Archive");
  const room = folder.roomId!;
  const scopeSlot = (await deriveEscrowKeys("tc-note", room)).slot;
  try {
    await saveNote("kept-note", "Keep", "kept when the folder is deleted");
    setNoteFolder("kept-note", folder.id);
    await writer.scopes.get(room)!.saveNow();
    await writer.index.saveNow();
    expect(provider.heads.get(scopeSlot)?.seq).toBe(1);
    const indexSeq = writer.index.getView().lastSeq;
    expect(indexSeq).toBeGreaterThan(0);

    provider.quota.add(slot);
    deleteFolder(folder.id);
    expect(listNotes()).toMatchObject([{ id: "kept-note", folderId: null }]);
    await writer.index.saveNow();
    expect(writer.index.getView().lastSeq).toBe(indexSeq);
    await writer.scopes.get(room)?.saveNow();
  } finally { writer.close(); }

  provider.quota.delete(slot);
  const reader = open("reader");
  try {
    await reader.index.restoreNow();
    await reader.scopes.get(room)?.restoreNow();
    expect(await loadNote("kept-note")).toBe("kept when the folder is deleted");
  } finally { reader.close(); }
});
