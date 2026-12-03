import { deriveEscrowKeys, EscrowClient, headHash, saveSettings, utf8 } from "@tik-choco/mistvault";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { createFolder, deleteFolder, listFolders, setFolderRoom } from "../mistlib";
import { createNoteScopeVaults } from "../vault/scopes";

vi.mock("../mistNode", () => ({ ensureMistNode: async () => {}, currentNodeId: () => "self", createSharedMistNode: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("restores a shared folder's deletion for a participant who missed the live message", async () => {
  const owner = memoryStorage();
  const offlinePeer = memoryStorage();
  const provider = new MemoryProvider();
  const options = { transportFor: () => provider };
  vi.stubGlobal("localStorage", owner);
  saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: "shared-backup", rev: 1 }, owner);
  saveSettings({ v: 1, code: "tcv1-bbbbbbbbbbbbbbbbbbbbbbbbbb", mode: "custom", room: "shared-backup", rev: 1 }, offlinePeer);
  const folder = createFolder("Team");
  const room = folder.roomId!;
  setFolderRoom(folder.id, room);
  const foldersKey = "tc-note:folders";
  offlinePeer.setItem(foldersKey, owner.getItem(foldersKey)!);
  const writer = createNoteScopeVaults({ ...options, nodeId: "owner", storage: owner });
  const stopWriter = writer.start();
  try {
    await writer.get(room)!.saveNow();
    expect(writer.get(room)!.getView().lastSeq).toBe(1);
    deleteFolder(folder.id);
    expect(listFolders()).toEqual([]);
  } finally {
    stopWriter();
  }

  vi.stubGlobal("localStorage", offlinePeer);
  const reader = createNoteScopeVaults({ ...options, nodeId: "peer", storage: offlinePeer });
  const stopReader = reader.start();
  try {
    await reader.get(room)?.restoreNow();
    expect(listFolders().map(folder => folder.id)).not.toContain(folder.id);
  } finally {
    stopReader();
  }
});

it("retries a deleted root after a provider rejection and application restart", async () => {
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  const provider = new MemoryProvider();
  const providerRoom = "shared-backup";
  saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: providerRoom, rev: 1 }, storage);
  const folder = createFolder("Work");
  const room = folder.roomId!;
  const options = { nodeId: "self", storage, transportFor: () => provider };
  const writer = createNoteScopeVaults(options);
  const stop = writer.start();
  const slot = (await deriveEscrowKeys("tc-note", room)).slot;
  try {
    await writer.get(room)!.saveNow();
    provider.quota.add(slot);
    deleteFolder(folder.id);
    await writer.get(room)!.saveNow();
    expect(writer.get(room)?.getView().lastSeq).toBe(1);
  } finally { stop(); }

  provider.quota.delete(slot);
  const retry = createNoteScopeVaults(options);
  const finish = retry.start();
  const reader = new EscrowClient(provider, providerRoom);
  try {
    await retry.get(room)!.saveNow();
    expect(retry.get(room)).toBeUndefined();
    expect(await reader.waitForProvider(1000)).toBe(true);
    const head = (await reader.fetchLatest("tc-note", room))!;
    expect(JSON.parse(new TextDecoder().decode(head.plaintext))).toMatchObject({
      rootId: folder.id, folders: [], tombstones: { folders: { [folder.id]: expect.any(Number) } },
    });
  } finally { reader.dispose(); finish(); }
});

it("honors a newer root revision when flushing an offline deletion", async () => {
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  const provider = new MemoryProvider();
  const providerRoom = "registered-provider";
  saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: providerRoom, rev: 1 }, storage);
  const folder = createFolder("Original");
  const room = folder.roomId!;
  const options = { nodeId: "self", storage, transportFor: () => provider };
  const writer = createNoteScopeVaults(options);
  const stop = writer.start();
  try { await writer.get(room)!.saveNow(); } finally { stop(); }
  deleteFolder(folder.id);

  const client = new EscrowClient(provider, providerRoom);
  try {
    expect(await client.waitForProvider(1000)).toBe(true);
    const latest = (await client.fetchLatest("tc-note", room))!;
    const copy = JSON.parse(new TextDecoder().decode(latest.plaintext));
    copy.folders[0].name = "Renamed offline";
    copy.folders[0].updatedAt = Date.now() + 1000;
    expect((await client.saveCheckpoint("tc-note", room, utf8(JSON.stringify(copy)),
      { schema: latest.head.schema, seq: latest.head.seq + 1, parent: await headHash(latest.head) })).type).toBe("ack");
  } finally { client.dispose(); }

  const reopened = createNoteScopeVaults(options);
  const finish = reopened.start();
  try {
    await reopened.get(room)!.restoreNow();
    expect(listFolders()).toMatchObject([{ id: folder.id, roomId: room, name: "Renamed offline" }]);
  } finally { finish(); }
});
