import { h, render } from "preact";
import { useState } from "preact/hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MistNodeLike } from "@tik-choco/mistai";

// Real Preact timing matters here: effects wait for a paint, but a new render
// first runs those still waiting, after the next keystroke has set its state.
const nodes = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../../lib/folderSync", () => ({
  folderSync: {
    prioritize: () => {}, livePeers: () => ["peer"], status: () => "connected",
    documentNode: (noteId: string) => nodes.get(noteId),
  },
}));
vi.mock("../../lib/mistNode", () => ({ currentNodeId: () => "me", createSharedMistNode: vi.fn() }));

import { CollabSession } from "../../lib/collab";
import { joinBlocks } from "../../lib/blocks";
import { useCollab } from "../useCollab";

const EVENT_RAW = 0;
type Handler = Parameters<MistNodeLike["onEvent"]>[0];

/** The two ends of one note's room. Messages arrive as tasks of their own. */
function connect(noteId: string): MistNodeLike {
  const handlers: Record<string, Handler | undefined> = {};
  const end = (me: string, other: string) => ({
    onEvent: (handler: Handler) => { handlers[me] = handler; },
    joinRoom: async () => {},
    leaveRoom: () => { delete handlers[me]; },
    sendMessage: (_to: string | null, payload: Uint8Array) => {
      setTimeout(() => handlers[other]?.(EVENT_RAW, me, payload), 0);
    },
  }) as unknown as MistNodeLike;
  nodes.set(noteId, end("me", "peer"));
  return end("peer", "me");
}

interface Note { noteId: string; title: string; blocks: string[]; active: number | null }
let screen: Note & { content: string; set(note: Partial<Note>): void };

function Editor({ initial }: { initial: Note }) {
  const [noteId, setNoteId] = useState(initial.noteId);
  const [title, setTitle] = useState(initial.title);
  const [content, setContent] = useState(joinBlocks(initial.blocks));
  const [blocks, setBlocks] = useState(initial.blocks);
  const [active, setActive] = useState(initial.active);
  useCollab({
    noteId, folderRoomId: "room", title, blocksSnapshot: blocks, activeBlockIndex: active,
    setTitle, setContent, setBlocksSnapshot: setBlocks,
  });
  screen = {
    noteId, title, blocks, active, content,
    set(next) {
      if (next.noteId !== undefined) setNoteId(next.noteId);
      if (next.title !== undefined) setTitle(next.title);
      if (next.active !== undefined) setActive(next.active);
      if (next.blocks) { setBlocks(next.blocks); setContent(joinBlocks(next.blocks)); }
    },
  };
  return null;
}

const root = { nodeType: 1, childNodes: [], firstChild: null } as unknown as Element;
const task = () => new Promise<void>((resolve) => setImmediate(resolve));
const settle = () => new Promise((resolve) => setTimeout(resolve, 120));
const peers: CollabSession[] = [];
const textOf = (session: CollabSession) => session.order.toArray().map((id) => session.blockContents.get(id));

async function openWithPeer(note: Note) {
  const peer = new CollabSession({ name: "Peer", color: "#888" }, {}, {
    ensure: async () => connect(note.noteId), currentId: () => "peer",
  });
  peers.push(peer);
  await peer.join("room");
  peer.seed(note.noteId, note.title, note.blocks);
  render(h(Editor, { initial: note }), root);
  await settle();
  return peer;
}

/** One key: the active block gets the character, as in LivePreviewEditor. */
async function key(character: string) {
  const blocks = screen.blocks.slice();
  blocks[screen.active!] += character;
  screen.set({ blocks });
  await task();
}

describe("typing while a peer has the note open", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal("document", {}); // render() only compares its root with it
    vi.spyOn(console, "debug").mockImplementation(() => {});
  });
  afterEach(() => {
    render(null, root);
    for (const peer of peers.splice(0)) peer.destroy();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps every key that comes before the next paint, on both sides", async () => {
    const peer = await openWithPeer({ noteId: "keys", title: "Title", blocks: ["first", ""], active: 1 });
    for (const character of "abcdefgh") await key(character);
    expect(screen.blocks).toEqual(["first", "abcdefgh"]);
    await settle();
    expect(screen.blocks).toEqual(["first", "abcdefgh"]);
    expect(screen.content).toBe("first\n\nabcdefgh");
    expect(textOf(peer)).toEqual(["first", "abcdefgh"]);
  });

  it("keeps keys that directly follow a split", async () => {
    const peer = await openWithPeer({ noteId: "split", title: "Title", blocks: ["one"], active: 0 });
    await key("!");
    screen.set({ blocks: ["one!", ""], active: 1 });
    await task();
    for (const character of "two") await key(character);
    await settle();
    expect(screen.blocks).toEqual(["one!", "two"]);
    expect(textOf(peer)).toEqual(["one!", "two"]);
  });

  it("keeps the keys, and the peer's text, when the peer edits another block meanwhile", async () => {
    const peer = await openWithPeer({ noteId: "both", title: "Title", blocks: ["theirs", ""], active: 1 });
    const id = peer.order.get(0);
    for (const character of "mine") {
      await key(character);
      peer.transact(() => peer.blockContents.set(id, peer.blockContents.get(id) + "+"));
    }
    await settle();
    expect(screen.blocks).toEqual(["theirs++++", "mine"]);
    expect(textOf(peer)).toEqual(["theirs++++", "mine"]);
  });

  it("does not write the next note into the document of the one just left", async () => {
    const peer = await openWithPeer({ noteId: "left", title: "Left", blocks: ["left"], active: 0 });
    connect("next");
    screen.set({ noteId: "next", title: "Next", blocks: ["next"], active: null });
    await settle();
    expect(textOf(peer)).toEqual(["left"]);
    expect(peer.meta.get("title")).toBe("Left");
    expect(screen.blocks).toEqual(["next"]);
  });
});
