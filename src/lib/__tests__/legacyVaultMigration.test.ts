import { createVault, deriveEscrowKeys, EscrowClient, saveSettings, utf8 } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { listFolders, loadNote } from "../mistlib";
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
vi.mock("../mistNode", () => ({ ensureMistNode: async () => {}, currentNodeId: () => "self", createSharedMistNode: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("keeps the legacy backup recoverable until the folder slot acknowledges its contents", async () => {
  const storage = memoryStorage();
  const provider = new MemoryProvider();
  const code = "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa";
  const room = "personal-backup";
  const oldSnapshot = {
    schema: "tc-note/vault/1",
    folders: [{ id: "work", name: "Work", parentId: null, updatedAt: 10 }],
    notes: [{ id: "n", title: "Report", markdown: "only backed-up copy", folderId: "work", favorite: false, updatedAt: 10, history: [] }],
    tombstones: { folders: {}, notes: {} },
  };
  vi.stubGlobal("localStorage", storage);
  saveSettings({ v: 1, code, mode: "custom", room, rev: 1 }, storage);
  const client = new EscrowClient(provider, room);
  const scopes = createNoteScopeVaults({ nodeId: "self", storage, transportFor: () => provider });
  let stop = () => {};
  let index: ReturnType<typeof createVault> | undefined;
  try {
    expect(await client.waitForProvider(1000)).toBe(true);
    expect((await client.saveCheckpoint("tc-note", code, utf8(JSON.stringify(oldSnapshot)),
      { schema: oldSnapshot.schema, seq: 1, parent: null })).type).toBe("ack");
    stop = scopes.start();
    index = createVault({ adapter: createVaultAdapter(), storage, transport: provider });
    await index.restoreNow();
    expect(await loadNote("n")).toBe("only backed-up copy");
    const folderSlot = (await deriveEscrowKeys("tc-note", listFolders()[0].roomId!)).slot;
    expect(provider.heads.has(folderSlot)).toBe(false);
    provider.quota.add(folderSlot);
    await scopes.get(listFolders()[0].roomId!)!.saveNow();
    expect(provider.heads.has(folderSlot)).toBe(false);
    await index.saveNow();

    const latest = (await client.fetchLatest("tc-note", code))!;
    const checkpoint = JSON.parse(new TextDecoder().decode(latest.plaintext));
    expect(latest.head.schema).toBe("tc-note/vault/2");
    expect(checkpoint.schema).toBe(latest.head.schema);
    expect(checkpoint.notes).toEqual([expect.objectContaining({ id: "n", markdown: "only backed-up copy" })]);
    provider.quota.delete(folderSlot);
    await scopes.get(listFolders()[0].roomId!)!.saveNow();
    await index.saveNow();
    const compact = (await client.fetchLatest("tc-note", code))!;
    expect(JSON.parse(new TextDecoder().decode(compact.plaintext)).notes).toEqual([]);
    index.dispose();
    stop();
    stop = () => {};

    vi.stubGlobal("localStorage", memoryStorage());
    const fresh = createVaultAdapter();
    await fresh.apply(fresh.parse(checkpoint, latest.head.schema));
    expect(await loadNote("n")).toBe("only backed-up copy");
    expect((await fresh.snapshot()).notes).toHaveLength(1);
    expect(() => fresh.parse(oldSnapshot, latest.head.schema)).toThrow();
    // Earlier compact indexes can carry the legacy head identifier.
    const previousIndex = JSON.parse(new TextDecoder().decode(compact.plaintext));
    expect(fresh.parse(previousIndex, oldSnapshot.schema)).toEqual(previousIndex);
  } finally {
    index?.dispose();
    stop();
    client.dispose();
  }
});
