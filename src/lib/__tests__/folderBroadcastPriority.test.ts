import { afterEach, expect, it, vi } from "vitest";
import { memoryStorage } from "@tik-choco/mistvault/testing";
import type { MistNodeLike } from "@tik-choco/mistai";
import { folderEntries, syncFolders } from "../folderRecords";
import { FolderSync } from "../folderSync";
import { createFolder, saveNote, setNoteFavorite, setNoteFolder } from "../mistlib";
import { subscribeNoteChanges } from "../noteChanges";

vi.mock("@tik-choco/mistlib-web", () => ({
  EVENT_PEER_CONNECTED: 2, EVENT_PEER_DISCONNECTED: 3, EVENT_RAW: 0, DELIVERY_RELIABLE: 0,
  storage_add: async () => "note-cid", storage_get: async () => new TextEncoder().encode("Body"),
}));
vi.mock("../mistNode", () => ({
  ensureMistNode: async () => {}, currentNodeId: () => "self", createSharedMistNode: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

it("keeps a just-edited folder live ahead of unedited folders when the editor switches away", async () => {
  vi.stubGlobal("localStorage", memoryStorage());
  const clock = vi.spyOn(Date, "now");
  const openedAt = Date.now();
  const peers = new Map<string, Parameters<MistNodeLike["onEvent"]>[0]>();
  const delivered: string[] = [];
  let release!: () => void;
  const reading = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
  const realtime = new FolderSync({
    nodeId: () => "self",
    folders: syncFolders,
    entries: folder => folderEntries(folder).map(entry => entry.key !== "n:note" ? entry : {
      ...entry, async read() { await reading(); return entry.read(); },
    }),
    apply: async () => false,
    subscribe: subscribeNoteChanges,
    createNode: () => {
      let handler: Parameters<MistNodeLike["onEvent"]>[0];
      return {
        init: async () => {}, joinRoom: id => { peers.set(id, handler); }, leaveRoom: () => {},
        onEvent: cb => { handler = cb; }, sendMessage: (_to, frame) => {
          const msg = JSON.parse(new TextDecoder().decode(frame.subarray(1)));
          if (msg.record?.note?.favorite) delivered.push(msg.record.note.id);
        },
      };
    },
  });
  try {
    clock.mockReturnValue(openedAt);
    const oldest = createFolder("Older folder");
    await saveNote("note", "Note", "Body");
    setNoteFolder("note", oldest.id);
    clock.mockReturnValue(openedAt + 100);
    const newer = Array.from({ length: 32 }, (_, i) => createFolder(`Newer folder ${i}`));
    realtime.prioritize(oldest.roomId!);
    realtime.start();
    await vi.waitFor(() => expect(realtime.status(oldest.roomId!)).toBe("connected"));
    expect(newer.filter(folder => !!realtime.status(folder.roomId!))).toHaveLength(31);
    peers.get(oldest.roomId!)!(2, "peer", null, oldest.roomId!);

    clock.mockReturnValue(openedAt + 200);
    setNoteFavorite("note", true);
    realtime.prioritize(null); // The user selects an unfiled note before the debounce fires.
    expect(realtime.status(oldest.roomId!), "the latest changed folder left before its edit could broadcast").not.toBeNull();
    await vi.waitFor(() => expect(reading).toHaveBeenCalled());
    realtime.prioritize(newer[0].roomId!);
    expect(realtime.status(oldest.roomId!)).toBe("connected");
    release();
    await vi.waitFor(() => expect(delivered).toEqual(["note"]));
    expect(realtime.status(oldest.roomId!)).toBeNull();
  } finally {
    realtime.dispose();
    clock.mockRestore();
  }
});
