import { createVault, saveSettings } from "@tik-choco/mistvault";
import type { MistNodeLike } from "@tik-choco/mistai";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { applyFolderRecord, folderEntries, syncFolders } from "../folderRecords";
import { FolderSync } from "../folderSync";
import { createFolder, saveNote, setFolderRoom, setNoteFolder } from "../mistlib";
import { subscribeNoteChanges } from "../noteChanges";
import { createVaultAdapter } from "../vault/adapter";
import { confirmedRotations } from "../vault/indexMetadata";
import { createNoteScopeVaults } from "../vault/scopes";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  EVENT_RAW: 0, EVENT_PEER_CONNECTED: 2, EVENT_PEER_DISCONNECTED: 3, DELIVERY_RELIABLE: 0,
  storage_add: async (_name: string, bytes: Uint8Array) => {
    const cid = `blob-${blobs.size}`;
    blobs.set(cid, bytes.slice());
    return cid;
  },
  storage_get: async (cid: string) => blobs.get(cid)!,
}));
vi.mock("../mistNode", () => ({ ensureMistNode: async () => {}, currentNodeId: () => "owner", createSharedMistNode: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("keeps private post-rotation notes out of a revoked room if its saved ID is pasted into Join existing", async () => {
  const storage = memoryStorage();
  const provider = new MemoryProvider();
  vi.stubGlobal("localStorage", storage);
  saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: "personal", rev: 1 }, storage);
  const folder = createFolder("Drafts");
  const revoked = folder.roomId!;
  setFolderRoom(folder.id, revoked);

  const received: string[] = [];
  let formerPeerOnline = false;
  let signalReceived: () => void;
  const firstNote = new Promise<void>(resolve => { signalReceived = resolve; });
  const createNode = (): MistNodeLike => {
    let handler: Parameters<MistNodeLike["onEvent"]>[0];
    let room: string;
    return {
      init: async () => {},
      onEvent: cb => { handler = cb; },
      joinRoom: id => {
        room = id;
        if (room === revoked && formerPeerOnline) {
          handler(2, "z-former-peer", null, room);
          const hello = new TextEncoder().encode(JSON.stringify({ ch: "hello", v: 1, digest: {} }));
          handler(0, "z-former-peer", Uint8Array.of(0x46, ...hello), room);
        }
      },
      leaveRoom: () => {},
      sendMessage: (_to, bytes) => {
        if (room !== revoked || !formerPeerOnline || bytes[0] !== 0x46) return;
        const message = JSON.parse(new TextDecoder().decode(bytes.subarray(1)));
        if (message.record?.kind === "note") {
          received.push(message.record.note.markdown);
          signalReceived();
        }
      },
    };
  };
  const sync = new FolderSync({ nodeId: () => "owner", createNode, folders: syncFolders,
    entries: folderEntries, apply: applyFolderRecord, subscribe: subscribeNoteChanges });
  const scopes = createNoteScopeVaults({ nodeId: "owner", storage, transportFor: () => provider }, sync);
  sync.start();
  const stop = scopes.start();
  const index = createVault({ adapter: createVaultAdapter(), storage, transport: provider });
  try {
    await scopes.get(revoked)!.saveNow();
    expect(scopes.get(revoked)?.getView().lastSeq).toBe(1);
    const replacement = setFolderRoom(folder.id, null).find(f => f.id === folder.id)!.roomId!;
    await scopes.get(replacement)!.saveNow();
    expect(confirmedRotations(storage)).toContainEqual(expect.objectContaining({ oldRoomId: revoked, newRoomId: replacement }));

    await saveNote("private", "Private draft", "written privately after rotating");
    setNoteFolder("private", folder.id);
    await scopes.get(replacement)!.saveNow();
    await index.saveNow();
    expect(index.getView().lastSeq).toBeGreaterThan(0);

    // FolderShareButton's Join existing action uses setFolderRoom on the existing folder.
    formerPeerOnline = true;
    setFolderRoom(folder.id, revoked);
    let timer: ReturnType<typeof setTimeout>;
    await Promise.race([firstNote, new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); })]);
    clearTimeout(timer!);
    expect(received).toEqual([]);
  } finally {
    index.dispose();
    stop();
    sync.dispose();
  }
});
