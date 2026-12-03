import { deriveEscrowKeys } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { createFolder, saveNote, setFolderRoom, setNoteFolder } from "../mistlib";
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
vi.mock("../mistNode", () => ({ ensureMistNode: async () => {}, currentNodeId: () => "self", createSharedMistNode: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("keeps a recoverable folder backup when stopping sharing with only a custom provider", async () => {
  const storage = memoryStorage();
  const provider = new MemoryProvider();
  const unregistered = new MemoryProvider();
  unregistered.online = false;
  vi.stubGlobal("localStorage", storage);
  const folder = createFolder("Shared drafts");
  const room = folder.roomId!;
  setFolderRoom(folder.id, room);
  const providerRoom = "registered-provider";
  const scopes = createNoteScopeVaults({ nodeId: "self", storage,
    transportFor: name => name === providerRoom ? provider : unregistered });
  scopes.hint(room, "c:" + providerRoom);
  const stop = scopes.start();
  try {
    await scopes.get(room)!.restoreNow();
    expect(scopes.get(room)!.configure("custom", providerRoom)).toBe(true);
    await saveNote("draft", "Draft", "Backed-up contents");
    setNoteFolder("draft", folder.id);
    await scopes.get(room)!.saveNow();
    const oldSlot = (await deriveEscrowKeys("tc-note", room)).slot;
    expect(provider.heads.has(oldSlot)).toBe(true);

    // Match the app's stop-sharing action: capture old writer, rotate, then request deletion.
    const deleteOldHead = scopes.prepareDeleteOldHead(room);
    const rotated = setFolderRoom(folder.id, null).find(record => record.id === folder.id)!;
    expect(rotated.roomId).not.toBe(room);
    const replacement = scopes.get(rotated.roomId!)!;
    expect(replacement.getView().config).toMatchObject({ mode: "custom", room: providerRoom, by: "self" });
    const newSlot = (await deriveEscrowKeys("tc-note", rotated.roomId!)).slot;
    provider.quota.add(newSlot);
    await deleteOldHead?.();
    expect(provider.heads.has(oldSlot)).toBe(true);
    expect(provider.heads.has(newSlot)).toBe(false);
    provider.quota.delete(newSlot);
    await replacement.saveNow();
    expect(provider.heads.has(newSlot)).toBe(true);
    expect(provider.heads.has(oldSlot)).toBe(true);

    expect({ oldBackup: provider.heads.has(oldSlot), newBackup: provider.heads.has(newSlot) || unregistered.heads.has(newSlot) })
      .not.toEqual({ oldBackup: false, newBackup: false });
  } finally {
    stop();
  }
});
