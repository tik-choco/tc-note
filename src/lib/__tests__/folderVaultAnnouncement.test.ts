import { saveSettings } from "@tik-choco/mistvault";
import { EVENT_PEER_CONNECTED, EVENT_RAW } from "@tik-choco/mistlib-web";
import type { MistNodeLike } from "@tik-choco/mistai";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import { applyFolderRecord, folderEntries, syncFolders } from "../folderRecords";
import { FolderSync } from "../folderSync";
import { createFolder, joinFolder, setFolderRoom } from "../mistlib";
import { subscribeNoteChanges } from "../noteChanges";
import { createNoteScopeVaults } from "../vault/scopes";

vi.mock("../mistNode", () => ({ ensureMistNode: async () => {}, currentNodeId: () => "owner", createSharedMistNode: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("announces the working vault room when a peer joins by bare room ID", async () => {
  const storage = memoryStorage();
  const provider = new MemoryProvider();
  const vaultRoom = "registered-personal-provider";
  vi.stubGlobal("localStorage", storage);
  saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: vaultRoom, rev: 1 }, storage);
  const folder = createFolder("Team");
  const room = folder.roomId!;
  setFolderRoom(folder.id, room);
  let handle: Parameters<MistNodeLike["onEvent"]>[0] | undefined;
  const sent: unknown[] = [];
  const realtime = new FolderSync({ nodeId: () => "owner", folders: syncFolders, entries: folderEntries,
    apply: applyFolderRecord, subscribe: subscribeNoteChanges, createNode: () => ({
      init: async () => {}, joinRoom: async () => {}, leaveRoom: () => {},
      onEvent: cb => { handle = cb; },
      sendMessage: (_to, bytes) => {
        if (bytes[0] === 0x46) sent.push(JSON.parse(new TextDecoder().decode(bytes.subarray(1))));
      },
    }) });
  const scopes = createNoteScopeVaults({ nodeId: "owner", storage, transportFor: () => provider }, realtime);
  realtime.start();
  const stop = scopes.start();
  try {
    await scopes.get(room)!.saveNow();
    expect(scopes.get(room)!.getView().room).toBe(vaultRoom);
    expect(scopes.get(room)!.getView().lastSeq).toBe(1);
    expect(realtime.status(room)).toBe("connected");

    handle!(EVENT_PEER_CONNECTED, "joining-peer", null, room);
    await vi.waitFor(() => expect(sent).toContainEqual(expect.objectContaining({ ch: "hello" })));
    const hello = new TextEncoder().encode(JSON.stringify({ ch: "hello", v: 1, digest: {} }));
    const frame = new Uint8Array(hello.length + 1);
    frame[0] = 0x46;
    frame.set(hello, 1);
    handle!(EVENT_RAW, "joining-peer", frame, room);
    await vi.waitFor(() => expect(sent).toContainEqual(expect.objectContaining({ ch: "records" })));
    expect(sent).toContainEqual({ ch: "vault-cfg", cfg: expect.objectContaining({ mode: "custom", room: vaultRoom }) });
  } finally {
    stop();
    realtime.dispose();
  }
});

it("uses the joiner's default for an old invite and then adopts the owner's config", async () => {
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  const provider = new MemoryProvider();
  saveSettings({ v: 1, code: "tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa", mode: "custom", room: "joiner-provider", rev: 1 }, storage);
  const scopes = createNoteScopeVaults({ nodeId: "peer", storage, transportFor: () => provider });
  const invite = new URL("https://example.test/?room=owner-room");
  scopes.hint("owner-room", invite.searchParams.get("mistl"));
  const stop = scopes.start();
  try {
    const joined = joinFolder("owner-room", "Joining");
    const scope = scopes.get(joined.roomId!)!;
    await scope.restoreNow();
    expect(scope.getView().config.by).toBe("");
    expect(scope.getView().room).toBe("joiner-provider");
    const cfg = { mode: "custom", room: "owner-provider", rev: 1, by: "owner" };
    expect(scope.receiveConfig(cfg, "owner")).toBe(true);
    expect(scope.getView().config).toEqual(cfg);
  } finally { stop(); }
});
