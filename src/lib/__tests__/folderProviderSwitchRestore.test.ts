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
vi.mock("../mistNode", () => ({
  ensureMistNode: async () => {},
  currentNodeId: () => "self",
  createSharedMistNode: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

it("requires restore before switching providers and publishes the restored folder after its new checkpoint acks", async () => {
  const personal = new MemoryProvider();
  const original = new MemoryProvider();
  const replacement = new MemoryProvider();
  function open(nodeId: string) {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: "personal", rev: 1 }, storage);
    const scopes = createNoteScopeVaults({
      nodeId,
      storage,
      transportFor: room => room === "original-provider" ? original : room === "replacement-provider" ? replacement : personal,
    });
    const stop = scopes.start();
    const index = createVault({ adapter: createVaultAdapter(), storage, transport: personal });
    return { scopes, index, close: () => { index.dispose(); stop(); } };
  }

  const writer = open("writer");
  const folder = createFolder("Archive");
  const room = folder.roomId!;
  const { slot } = await deriveEscrowKeys("tc-note", room);
  try {
    const scope = writer.scopes.get(room)!;
    await scope.restoreNow();
    expect(scope.configure("custom", "original-provider")).toBe(true);
    await saveNote("draft", "Draft", "body stored only at the original provider");
    setNoteFolder("draft", folder.id);
    await scope.saveNow();
    await writer.index.saveNow();
    expect(original.heads.get(slot)?.seq).toBe(1);
    expect(writer.index.getView().lastSeq).toBeGreaterThan(0);
  } finally {
    writer.close();
  }

  original.online = false;
  const switcher = open("switcher");
  try {
    await switcher.index.restoreNow();
    const scope = switcher.scopes.get(room)!;
    expect(scope.getView().config.room).toBe("original-provider");
    expect(scope.getView().lastSeq).toBe(0);
    expect(await loadNote("draft")).toBe("");

    expect(scope.configure("custom", "replacement-provider")).toBe(false);
    expect(scope.configure("off")).toBe(false);
    await switcher.index.saveNow();
    expect(replacement.heads.has(slot)).toBe(false);

    original.online = true;
    original.advertise();
    await scope.restoreNow();
    const body = "body stored only at the original provider";
    expect(await loadNote("draft")).toBe(body);
    expect(scope.configure("custom", "replacement-provider")).toBe(true);
    replacement.quota.add(slot);
    await scope.saveNow();
    await switcher.index.saveNow();
    const index = createVaultAdapter();
    expect((await index.snapshot()).folders[0].cfg?.room).toBe("original-provider");
    expect(replacement.heads.has(slot)).toBe(false);

    replacement.quota.delete(slot);
    await scope.saveNow();
    expect(replacement.heads.get(slot)?.seq).toBe(1);
    await switcher.index.saveNow();
  } finally {
    switcher.close();
  }

  original.online = false;
  const fresh = open("fresh");
  try {
    await fresh.index.restoreNow();
    const scope = fresh.scopes.get(room)!;
    expect(scope.getView().config.room).toBe("replacement-provider");
    await scope.restoreNow();
    expect(await loadNote("draft")).toBe("body stored only at the original provider");
  } finally { fresh.close(); }
});
