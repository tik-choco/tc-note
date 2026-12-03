/// <reference types="node" />
import { acknowledgeFolder } from "../vault/__tests__/checkpointFixture";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MistNodeLike } from "@tik-choco/mistai";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  EVENT_RAW: 0, EVENT_PEER_CONNECTED: 2, EVENT_PEER_DISCONNECTED: 3, DELIVERY_RELIABLE: 0,
  storage_add: async (_name: string, bytes: Uint8Array) => {
    const cid = createHash("sha256").update(bytes).digest("hex");
    blobs.set(cid, bytes.slice());
    return cid;
  },
  storage_get: async (cid: string) => {
    const bytes = blobs.get(cid);
    if (!bytes) throw Error("missing CID");
    return bytes;
  },
}));
vi.mock("../mistNode", () => ({ ensureMistNode: async () => {}, currentNodeId: () => "", createSharedMistNode: vi.fn() }));
import { FolderSync } from "../folderSync";
import { applyFolderRecord, folderEntries, syncFolders } from "../folderRecords";
import { createFolder, deleteFolder, deleteNote, joinFolder, listFolders, listNotes, loadNote, migrateFolderRooms,
  renameFolder, saveNote, setFolderRoom, setNoteFolder } from "../mistlib";
import { notifyNoteChange, subscribeNoteChanges } from "../noteChanges";
import { createFolderVaultAdapter } from "../vault/adapter";
import { mergeRecords } from "../vault/merge";
import { CollabSession } from "../collab";
import { deletedScopes } from "../vault/folderLifecycle";
import { MAX_CLOCK_AHEAD_MS } from "../vault/metadata";

const context = new AsyncLocalStorage<Map<string, string>>();
const active = () => context.getStore()!;
type Handler = Parameters<MistNodeLike["onEvent"]>[0];
const rooms = new Map<string, Map<string, Handler>>();
const peers: Peer[] = [];
const frames: Uint8Array[] = [];

class Peer {
  store = new Map<string, string>();
  sync: FolderSync;
  id: string;
  constructor(id: string) {
    this.id = id;
    this.sync = new FolderSync({
      nodeId: () => id, createNode: () => this.node(), folders: syncFolders, entries: folderEntries, apply: applyFolderRecord,
      subscribe: cb => subscribeNoteChanges(() => { if (active() === this.store) cb(); }),
    });
    peers.push(this);
  }
  run<T>(fn: () => T) { return context.run(this.store, fn); }
  start() { this.run(() => this.sync.start()); }
  stop() { this.run(() => this.sync.dispose()); }
  private node(): MistNodeLike {
    let handler: Handler;
    let room: string;
    return {
      init: async () => {},
      // Match the installed mistai shared-node handle: it consumes the room tag during dispatch.
      onEvent: cb => { handler = (type, from, data) => this.run(() => cb(type, from, data)); },
      joinRoom: id => {
        room = id;
        const members = rooms.get(id) ?? new Map<string, Handler>();
        const previous = [...members];
        members.set(this.id, handler);
        rooms.set(id, members);
        for (const [peer, other] of previous) {
          other(2, this.id, null, id);
          handler(2, peer, null, id);
        }
      },
      leaveRoom: () => {
        if (!rooms.get(room)?.delete(this.id)) return;
        for (const cb of rooms.get(room)!.values()) cb(3, this.id, null, room);
      },
      sendMessage: (to, bytes) => {
        frames.push(bytes);
        for (const [peer, cb] of rooms.get(room) ?? []) {
          if (peer !== this.id && (!to || peer === to)) cb(0, this.id, bytes, room);
        }
      },
    };
  }
}

async function settle() {
  // Allow CID reads, note writes, room joins and debounced record broadcasts to drain.
  for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 110));
}
async function pair() {
  const a = new Peer("a"), b = new Peer("b");
  const root = a.run(() => createFolder("Root"));
  a.run(() => setFolderRoom(root.id, root.roomId!));
  b.run(() => joinFolder(root.roomId!, "Joining"));
  a.start(); b.start();
  await settle();
  expect(b.run(listFolders)[0]).toMatchObject({ id: root.id, name: "Root", roomId: root.roomId });
  return { a, b, root, room: root.roomId! };
}
beforeEach(() => {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => active().get(key) ?? null,
    setItem: (key: string, value: string) => { active().set(key, value); },
    removeItem: (key: string) => { active().delete(key); },
  });
});
afterEach(() => {
  for (const peer of peers.splice(0)) peer.stop();
  rooms.clear(); blobs.clear(); frames.length = 0;
  vi.unstubAllGlobals();
});

describe("folder-room sync", () => {
  it("keeps a later offline note edit filed after a concurrent folder deletion in live sync and restore", async () => {
    const { a, b, root, room } = await pair();
    await a.run(async () => { await saveNote("n", "Note", "before"); setNoteFolder("n", root.id); });
    await settle();
    b.stop();
    a.run(() => deleteFolder(root.id));
    const deletion = a.run(() => deletedScopes()[0]);
    expect(a.run(listNotes)[0].folderId).toBeNull();
    const restored = new Peer("restore-only");
    restored.store = new Map(a.store);
    const remote = await b.run(async () => {
      const clock = vi.spyOn(Date, "now").mockReturnValue(deletion.at + 1000);
      try { await saveNote("n", "Note", "edited offline"); }
      finally { clock.mockRestore(); }
      return createFolderVaultAdapter(room).snapshot();
    });
    await restored.run(async () => {
      const adapter = createFolderVaultAdapter(room);
      adapter.setDeletion(deletion);
      await adapter.apply(adapter.merge(await adapter.snapshot(), remote));
    });
    b.start();
    await vi.waitFor(() => expect(a.run(listNotes)[0]?.folderId).toBe(root.id));
    for (const peer of [a, b, restored]) {
      expect(peer.run(listFolders)).toMatchObject([{ id: root.id, roomId: room }]);
      expect(peer.run(listNotes)).toMatchObject([{ id: "n", folderId: root.id }]);
      expect(await peer.run(() => loadNote("n"))).toBe("edited offline");
    }
  });

  it("does not advance unrelated note or folder edits after receiving a far-future record", async () => {
    const { a, b, root } = await pair();
    const unrelated = a.run(() => createFolder("Unrelated"));
    const now = Date.now();
    const future = now + MAX_CLOCK_AHEAD_MS - 10000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(future);
    try {
      await b.run(async () => { await saveNote("future", "Future", "remote"); setNoteFolder("future", root.id); });
    } finally { clock.mockRestore(); }
    await vi.waitFor(() => expect(a.run(listNotes).find(n => n.id === "future")?.updatedAt).toBeGreaterThanOrEqual(future));
    await a.run(async () => {
      await saveNote("same-folder", "Other", "same folder");
      setNoteFolder("same-folder", root.id);
      await saveNote("other-folder", "Other", "other folder");
      setNoteFolder("other-folder", unrelated.id);
      renameFolder(unrelated.id, "Renamed locally");
      const old = listNotes().find(n => n.id === "future")!.updatedAt;
      await saveNote("future", "Future", "local");
      expect(listNotes().find(n => n.id === "future")?.updatedAt).toBe(old + 1);
      for (const note of listNotes().filter(n => n.id !== "future")) expect(note.updatedAt).toBeLessThan(now + 10000);
      expect(listFolders().find(f => f.id === unrelated.id)?.updatedAt).toBeLessThan(now + 10000);
    });
  });

  it("migrates private and formerly shared folders once and rotates an invite on stop", async () => {
    const p = new Peer("p");
    await p.run(async () => {
      localStorage.setItem("tc-note:folders", JSON.stringify([{ id: "a", name: "A", parentId: null },
        { id: "b", name: "B", parentId: null, roomId: "legacy" }]));
      const first = migrateFolderRooms();
      expect(first[0]).toMatchObject({ roomId: expect.stringMatching(/^[\w-]{36}$/), shared: false });
      expect(first[1]).toMatchObject({ roomId: "legacy", shared: true });
      expect(migrateFolderRooms()).toEqual(first);
      expect(setFolderRoom("b", null)[1].roomId).toBe("legacy");
      await acknowledgeFolder("legacy");
      expect(setFolderRoom("b", null)[1]).toMatchObject({ shared: false });
      expect(listFolders()[1].roomId).not.toBe("legacy");
    });
  });


  it("links an existing local folder by room ID while preserving its notes and the owner's identity", async () => {
    const a = new Peer("a"), b = new Peer("b");
    const root = a.run(() => createFolder("Owner"));
    a.run(() => setFolderRoom(root.id, root.roomId!));
    const local = b.run(() => createFolder("Joining"));
    await b.run(async () => {
      await saveNote("local", "Local", "keep me");
      setNoteFolder("local", local.id);
      setFolderRoom(local.id, root.roomId!);
    });
    a.start(); b.start();
    await settle();
    for (const p of [a, b]) {
      expect(p.run(listFolders)).toMatchObject([{ id: root.id, name: "Owner" }]);
      expect(p.run(listNotes)[0].folderId).toBe(root.id);
      expect(await p.run(() => loadNote("local"))).toBe("keep me");
    }
  });

  it("syncs closed notes, full history, child rooms, moves and deletes across independent stores", async () => {
    const { a, b, root } = await pair();
    const child = a.run(() => createFolder("Child", root.id));
    await a.run(async () => {
      await saveNote("n", "One", "first");
      setNoteFolder("n", root.id);
      await saveNote("private", "Private", "unfiled");
    });
    await settle();
    expect(await b.run(() => loadNote("n"))).toBe("first");
    expect(b.run(listNotes).map(n => n.id)).toEqual(["n"]);
    expect(b.run(listFolders).find(f => f.id === child.id)).toMatchObject({ parentId: root.id, roomId: child.roomId });
    expect(a.sync.livePeers(child.roomId!)).toEqual(["b"]);
    await b.run(() => saveNote("n", "Two", "second"));
    await settle();
    expect(await a.run(() => loadNote("n"))).toBe("second");
    expect((await a.run(() => createFolderVaultAdapter(root.roomId!).snapshot())).notes.find(n => n.id === "n")?.history.length).toBe(2);
    a.run(() => setNoteFolder("n", child.id));
    await settle();
    expect(b.run(listNotes)[0].folderId).toBe(child.id);
    const departed = a.run(() => folderEntries(root)).find(e => e.key === "n:n");
    expect((await departed!.read()).kind).toBe("removeNote");
    b.run(() => deleteNote("n"));
    await settle();
    expect(a.run(listNotes).map(n => n.id)).toEqual(["private"]);
    a.run(() => deleteFolder(child.id));
    await settle();
    expect(b.run(listFolders).map(f => f.id)).toEqual([root.id]);
  });

  it("rejoins after concurrent equal-clock edits and picks the same record as a vault restore", async () => {
    const { a, b, root } = await pair();
    await a.run(async () => { await saveNote("n", "start", "before"); setNoteFolder("n", root.id); });
    await settle();
    b.stop();
    const now = Date.now() + 3000;
    vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await a.run(() => saveNote("n", "same", "apple"));
      await b.run(() => saveNote("n", "same", "zebra"));
      const adapter = createFolderVaultAdapter(root.roomId!);
      const local = await a.run(() => adapter.snapshot());
      const remote = await b.run(() => adapter.snapshot());
      const expected = a.run(() => adapter.merge(local, remote));
      b.start();
      await settle();
      for (const peer of [a, b]) expect((await peer.run(() => adapter.snapshot())).notes).toEqual(expected.notes);
    } finally { vi.restoreAllMocks(); }
  });


  it("resolves concurrent offline moves without duplicating a note in either destination", async () => {
    const { a, b, root } = await pair();
    const left = a.run(() => createFolder("Left", root.id));
    const right = a.run(() => createFolder("Right", root.id));
    await a.run(async () => { await saveNote("move", "Move", "body"); setNoteFolder("move", root.id); });
    await settle();
    b.stop();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3000);
    try {
      a.run(() => setNoteFolder("move", left.id));
      b.run(() => setNoteFolder("move", right.id));
      const leftVault = createFolderVaultAdapter(left.roomId!);
      const rightVault = createFolderVaultAdapter(right.roomId!);
      const expected = mergeRecords((await a.run(() => leftVault.snapshot())).notes,
        (await b.run(() => rightVault.snapshot())).notes, {}, {}).records;
      b.start();
      await settle();
      for (const peer of [a, b]) {
        const owner = peer.run(listNotes).find(n => n.id === "move")!;
        expect(owner.folderId).toBe(expected[0].folderId);
        await peer.run(() => acknowledgeFolder(owner.folderId === left.id ? left.roomId! : right.roomId!));
        const notes = await peer.run(async () => [...(await leftVault.snapshot()).notes, ...(await rightVault.snapshot()).notes]);
        expect(notes).toEqual(expected);
      }
    } finally { vi.restoreAllMocks(); }
  });

  it("sends a departure to an old-folder-only peer and rejects a replay after deletion", async () => {
    const { a, b, root, room } = await pair();
    await a.run(async () => { await saveNote("move", "Move", "body"); setNoteFolder("move", root.id); });
    await settle();
    const old = await a.run(() => folderEntries(root).find(e => e.key === "n:move")!.read());
    b.stop();
    a.run(() => setNoteFolder("move", createFolder("Private destination").id));
    b.start();
    await settle();
    expect(b.run(listNotes)).toEqual([]);
    await b.run(() => applyFolderRecord(room, old));
    expect(b.run(listNotes)).toEqual([]);
    expect(b.run(listFolders)).toHaveLength(1);
  });

  it("carries the provider copy when the source writer receives a move before the note", async () => {
    const { a, b, root, room } = await pair();
    b.stop();
    await a.run(async () => { await saveNote("draft", "Draft", "In the source backup"); setNoteFolder("draft", root.id); });
    const original = await a.run(() => createFolderVaultAdapter(room).snapshot());
    const dest = a.run(() => createFolder("Private"));
    a.run(() => setNoteFolder("draft", dest.id));
    const removal = await a.run(() => folderEntries(root).find(e => e.key === "n:draft")!.read());
    await b.run(async () => {
      await applyFolderRecord(room, removal);
      const vault = createFolderVaultAdapter(room);
      expect(vault.canSave(root.id)).toBe(false);
      const remote = vault.parse(original, vault.schema);
      await vault.apply(vault.merge(await vault.snapshot(), remote));
      expect(listNotes()).toEqual([]);
      expect(vault.canSave(root.id)).toBe(true);
      expect((await vault.snapshot()).notes).toEqual(original.notes);
    });
  });

  it("retains the source-only peer's backup until the destination confirms the live move", async () => {
    const { a, b, root, room } = await pair();
    await a.run(async () => { await saveNote("draft", "Draft", "Original"); setNoteFolder("draft", root.id); });
    await settle();
    const dest = a.run(() => createFolder("Private"));
    a.run(() => setNoteFolder("draft", dest.id));
    await settle();
    expect(b.run(listNotes)).toEqual([]);
    const source = createFolderVaultAdapter(room);
    expect((await b.run(() => source.snapshot())).notes).toMatchObject([{ id: "draft", markdown: "Original" }]);
    await a.run(() => acknowledgeFolder(dest.roomId!));
    a.run(() => notifyNoteChange("local"));
    await settle();
    const released = await b.run(() => source.snapshot());
    expect(released.notes).toEqual([]);
    expect(released.moves?.draft).toBe(dest.id);
  });

  it("elects the smallest live peer, exchanges config on hello, and isolates the rotated room", async () => {
    const { a, b, room, root } = await pair();
    expect(a.sync.isWriter(room)).toBe(true);
    expect(b.sync.isWriter(room)).toBe(false);
    const cfg = { mode: "custom", room: "storage", rev: 3, by: "a" };
    const receive = vi.fn(() => false);
    b.run(() => b.sync.setVaultCfgHandler(room, { current: () => null, receive }));
    a.run(() => a.sync.setVaultCfgHandler(room, { current: () => cfg, receive: () => false }));
    expect(receive).toHaveBeenCalledWith(cfg, "a");
    const updated = { ...cfg, mode: "off", room: "", rev: 4 };
    const adopted = vi.fn(() => false);
    a.run(() => a.sync.setVaultCfgHandler(room, { current: () => cfg, receive: adopted }));
    b.run(() => b.sync.setVaultCfgHandler(room, { current: () => updated,
      receive: value => (value as typeof cfg).rev === updated.rev }));
    adopted.mockClear();
    a.run(() => a.sync.broadcastVaultCfg(room, updated));
    expect(adopted).toHaveBeenCalledWith(updated, "b");
    a.run(() => setFolderRoom(root.id, null));
    expect(b.sync.isWriter(room)).toBe(true);
    expect(b.run(listFolders)[0].roomId).toBe(room);
    await a.run(async () => { await saveNote("secret", "New", "new room"); setNoteFolder("secret", root.id); });
    await settle();
    expect(b.run(listNotes)).toEqual([]);
  });

  it("transfers oversized notes and attachment references by CID within the frame limit", async () => {
    const { a, b, root } = await pair();
    const markdown = "long ".repeat(12000) + "![image](data:image/png;base64," + "A".repeat(20000) + ")";
    await a.run(async () => { await saveNote("large", "Large", markdown); setNoteFolder("large", root.id); });
    await settle();
    expect(await b.run(() => loadNote("large"))).toBe(markdown);
    expect(Math.max(...frames.map(f => f.byteLength))).toBeLessThan(48 * 1024);
    expect(frames.some(f => new TextDecoder().decode(f).includes("A".repeat(100)))).toBe(false);
  });

  it("routes Yjs by note ID even when two notes use the same connected room", async () => {
    const { a, b, room } = await pair();
    const session = (p: Peer, note: string) => new CollabSession({ name: p.id, color: "#888" }, {},
      { ensure: async () => p.sync.documentNode(note), currentId: () => p.id });
    const first = session(a, "one"), unrelated = session(b, "two"), same = session(b, "one");
    try {
      await a.run(() => first.join(room)); await b.run(() => unrelated.join(room));
      a.run(() => first.seed("one", "title", ["body"]));
      expect(unrelated.order.length).toBe(0);
      await b.run(() => same.join(room));
      expect(same.meta.get("title")).toBe("title");
      b.run(() => same.transact(() => same.meta.set("title", "edited")));
      expect(first.meta.get("title")).toBe("edited");
    } finally { first.destroy(); unrelated.destroy(); same.destroy(); }
  });

  it("prioritizes the open folder within 32 rooms and ignores out-of-scope deletions and impossible clocks", async () => {
    const p = new Peer("p");
    p.run(() => {
      const folders = Array.from({ length: 35 }, (_, i) => createFolder(String(i)));
      p.sync.prioritize(folders[0].roomId!); p.start();
      expect(p.sync.status(folders[0].roomId!)).toBeTruthy();
      expect(folders.filter(f => p.sync.status(f.roomId!))).toHaveLength(32);
    });
    await p.run(async () => {
      const [first, other] = listFolders();
      await saveNote("x", "private", "private"); setNoteFolder("x", other.id);
      await applyFolderRecord(first.roomId!, { kind: "removeNote", id: "x", at: Date.now() + 100 });
      await applyFolderRecord(other.roomId!, { kind: "removeNote", id: "x", at: Number.MAX_SAFE_INTEGER });
      expect(await loadNote("x")).toBe("private");
    });
  });
});
