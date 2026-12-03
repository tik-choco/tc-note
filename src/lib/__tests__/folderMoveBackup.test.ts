import { createVault, deriveEscrowKeys, saveSettings } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { createFolder, loadNote, saveNote, setNoteFolder } from "../mistlib";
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

it("preserves the latest backup of an existing note until its destination accepts the move", async () => {
  const provider = new MemoryProvider();
  function open(nodeId: string) {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: "personal", rev: 1 }, storage);
    const scopes = createNoteScopeVaults({ nodeId, storage, transportFor: () => provider });
    const stop = scopes.start();
    const index = createVault({ adapter: createVaultAdapter(), storage, transport: provider });
    return { scopes, index, close: () => { index.dispose(); stop(); } };
  }

  const writer = open("writer");
  const source = createFolder("Inbox");
  const destination = createFolder("Projects");
  const destinationSlot = (await deriveEscrowKeys("tc-note", destination.roomId!)).slot;
  try {
    const from = writer.scopes.get(source.roomId!)!;
    const to = writer.scopes.get(destination.roomId!)!;
    await saveNote("draft", "Draft", "already backed up");
    setNoteFolder("draft", source.id);
    await from.saveNow();
    await to.saveNow();
    await writer.index.saveNow();
    expect(from.getView().lastSeq).toBe(1);
    expect(to.getView().lastSeq).toBe(1);
    expect(writer.index.getView().lastSeq).toBeGreaterThan(0);

    provider.quota.add(destinationSlot);
    setNoteFolder("draft", destination.id);
    await to.saveNow();
    expect(to.getView().lastSeq).toBe(1);
    await from.saveNow();
    await writer.index.saveNow();
    expect(await loadNote("draft")).toBe("already backed up");
  } finally { writer.close(); }

  provider.quota.delete(destinationSlot);
  const reader = open("reader");
  try {
    await reader.index.restoreNow();
    await reader.scopes.get(source.roomId!)!.restoreNow();
    await reader.scopes.get(destination.roomId!)!.restoreNow();
    expect(await loadNote("draft")).toBe("already backed up");
  } finally { reader.close(); }
});
