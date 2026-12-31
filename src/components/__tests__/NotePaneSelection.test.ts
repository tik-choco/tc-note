import { h, render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MistNodeLike } from "@tik-choco/mistai";

// The real NotePane with a real shared document and a peer writing into it.
// Only the views are left out: what BlockEditor is given is what is on screen.
const mocks = vi.hoisted(() => ({
  connected: true,
  node: undefined as unknown,
  editor: undefined as unknown,
  body: "",
  rows: false,
  toMarkdown: undefined as unknown as (file: File) => Promise<{ markdown: string }>,
  notes: [{ id: "note", title: "Title", folderId: "folder", cid: "c1", updatedAt: 1 }],
}));
vi.mock("../../lib/folderSync", () => ({
  folderSync: {
    prioritize: () => {}, livePeers: () => mocks.connected ? ["peer"] : [], status: () => "connected", documentNode: () => mocks.node,
  },
}));
vi.mock("../../lib/mistNode", () => ({ currentNodeId: () => "me", createSharedMistNode: vi.fn() }));
vi.mock("../../lib/mistlib", () => ({
  listNotes: () => mocks.notes, loadNote: async () => mocks.body, saveNote: async () => {}, setNoteFolder: () => {},
}));
vi.mock("../../lib/noteDocExport", () => ({ schedulePublishNoteDocIndex: () => {} }));
vi.mock("../../lib/noteIcons", () => ({ setNoteIcon: () => {} }));
vi.mock("../../hooks/useBlockDates", () => ({ useBlockDates: () => null }));
vi.mock("../../hooks/useAppSettings", () => ({
  useAppSettings: () => ({ language: "en" }), useT: () => (key: string) => key,
}));
vi.mock("../BlockEditor", async (importOriginal) => {
  const { h } = await import("preact");
  const { BlockEditor } = await importOriginal<typeof import("../BlockEditor")>();
  return { BlockEditor: (props: Parameters<typeof BlockEditor>[0]) => {
    mocks.editor = props;
    return mocks.rows ? h(BlockEditor, props) : null;
  } };
});
vi.mock("../Block", () => ({ Block: (props: { index: number; onPasteImage: unknown }) => {
  pasteInto[props.index] = props.onPasteImage as (file: File) => void;
  return null;
} }));
vi.mock("../InsertMenu", () => ({ InsertMenu: () => null }));
vi.mock("../PageTitle", () => ({ PageTitle: () => null }));
vi.mock("../Icon", () => ({ Icon: () => null }));
vi.mock("../../lib/storageDriveInbox", () => ({ syncDroppedFileToTcStorage: async () => {} }));
vi.mock("../../lib/files", () => ({
  fileToMarkdown: (file: File) => mocks.toMarkdown(file), renameGenericClipboardImage: (file: File) => file,
}));
vi.mock("../NoteWorkspace", () => ({ NoteWorkspace: (props: { children: unknown }) => props.children }));
vi.mock("../IconPicker", () => ({ IconPicker: () => null }));
vi.mock("../NoteLoadFailure", () => ({ NoteLoadFailure: () => null }));

import { CollabSession } from "../../lib/collab";
import { createBlockActions } from "../../lib/blockActions";
import { reconcileBlockIds } from "../../lib/blockDiff";
import { joinBlocks } from "../../lib/blocks";
import type { BlockEditor } from "../BlockEditor";
import { NotePane, type NotePaneHandle } from "../NotePane";

const pasteInto: ((file: File) => void)[] = [];
type Handler = Parameters<MistNodeLike["onEvent"]>[0];
const editor = () => mocks.editor as Parameters<typeof BlockEditor>[0];
const selected = () => [...editor().selectedBlocks].sort((a, b) => a - b).map((i) => editor().blocks[i]);
const task = () => new Promise<void>((resolve) => setImmediate(resolve));
const settle = () => new Promise((resolve) => setTimeout(resolve, 120));

/** Just enough of an element for Preact to put the pane's own two in. */
class FakeElement extends EventTarget {
  nodeType = 1;
  childNodes: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  attributes = [];
  namespaceURI = "http://www.w3.org/1999/xhtml";
  get firstChild() { return this.childNodes[0] ?? null; }
  get nextSibling(): FakeElement | null { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  // Preact listens for the names it finds here.
  ondragstart = null; ondragover = null; ondrop = null; ondragend = null;
  className = "";
  setAttribute(name: string, value: string) { if (name === "class") this.className = value; }
  getBoundingClientRect() { return { top: 0, height: 10 }; }
  all(className: string): FakeElement[] {
    return this.childNodes.flatMap((child) => [
      ...(child.className.split(" ").includes(className) ? [child] : []), ...child.all(className)]);
  }
  removeAttribute() {}
  querySelector() { return null; }
  contains() { return true; }
  insertBefore(child: FakeElement, before: FakeElement | null) {
    child.remove();
    const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(at, 0, child);
    child.parentNode = this;
  }
  removeChild(child: FakeElement) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
  }
  remove() { this.parentNode?.removeChild(this); }
}

let held: (() => void)[] | null = null;
let root: FakeElement;
let peer: CollabSession;
let undo: (() => void) | undefined;
let toasts: string[];
let handle: NotePaneHandle | null;
let copied: string[];
let finishCopy: (() => void) | null;

/** The two ends of the note's room. */
function connect(): MistNodeLike {
  const handlers: Record<string, Handler | undefined> = {};
  const end = (me: string, other: string) => ({
    onEvent: (handler: Handler) => { handlers[me] = handler; },
    joinRoom: async () => {},
    leaveRoom: () => { delete handlers[me]; },
    sendMessage: (_to: string | null, payload: Uint8Array) => {
      const deliver = () => handlers[other]?.(0, me, payload);
      if (held) held.push(deliver);
      else setTimeout(deliver, 0);
    },
  }) as unknown as MistNodeLike;
  mocks.node = end("me", "peer");
  return end("peer", "me");
}

async function open(blocks: string[]) {
  mocks.body = joinBlocks(blocks);
  const node = connect();
  peer = new CollabSession({ name: "Peer", color: "#888" }, {}, { ensure: async () => node, currentId: () => "peer" });
  await peer.join("room");
  peer.seed("note", "Title", blocks);
  const props = {
    id: "main", focused: true, docked: false, initialRef: "note", notes: mocks.notes, files: [], showDates: false,
    folders: [{ id: "folder", name: "Folder", roomId: "room" }],
    showToast: (text: string, action?: () => void) => { toasts.push(text); undo = action; },
    setNotes: () => {}, icon: () => undefined, onState: () => {}, onHandle: (_id: string, next: NotePaneHandle | null) => { handle = next; }, onOpenWikiLink: () => {},
    onOpenShortcuts: () => {}, onOpenSettings: () => {}, onImportMarkdown: () => {},
    renderHead: () => null, renderFile: () => null,
  } as unknown as Parameters<typeof NotePane>[0];
  render(h(NotePane, props), root as unknown as Element);
  await settle();
  expect(editor().blocks).toEqual(blocks);
}

const theirs = () => peer.order.toArray().map((id) => peer.blockContents.get(id));
const addAt = (index: number, value: string) => peer.transact(() => {
  const id = crypto.randomUUID();
  peer.order.insert(index, [id]);
  peer.blockContents.set(id, value);
});
const removeAt = (index: number) => peer.transact(() => {
  peer.blockContents.delete(peer.order.get(index));
  peer.order.delete(index);
});
/** The peer drags a block, and its app writes that as useCollab does. */
function reorder(from: number, to: number) {
  const before = theirs() as string[];
  let after = before;
  createBlockActions({
    content: joinBlocks(before), blocksSnapshot: before, activeBlockIndex: null,
    setContent: () => {}, setBlocksSnapshot: (blocks) => { after = blocks; }, setActiveBlockIndex: () => {},
  }).reorderBlock(from, to);
  const { contentWrites, orderOps } = reconcileBlockIds(peer.order.toArray(), before, after, () => crypto.randomUUID());
  peer.transact(() => {
    for (const { id, value } of contentWrites) peer.blockContents.set(id, value);
    for (const op of orderOps) {
      if (op.type === "delete") peer.order.delete(op.index, op.count);
      else peer.order.insert(op.index, op.ids);
    }
  });
}

async function select(anchor: number, focus = anchor) {
  editor().onSelectRange(anchor, focus);
  await settle();
}
function press(key: string, modifiers: { shiftKey?: boolean; ctrlKey?: boolean } = {}) {
  window.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key, ...modifiers }));
}
async function expectBoth(blocks: string[]) {
  await settle();
  expect(editor().blocks).toEqual(blocks);
  expect(theirs()).toEqual(blocks);
}

describe("block selection while a peer has the note open", () => {
  beforeEach(() => {
    mocks.connected = true;
    mocks.rows = false;
    toasts = [];
    copied = [];
    finishCopy = null;
    undo = undefined;
    root = new FakeElement();
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    vi.stubGlobal("window", Object.assign(new EventTarget(), {
      setTimeout, clearTimeout, getSelection: () => null,
    }));
    vi.stubGlobal("document", Object.assign(new EventTarget(), {
      createElementNS: () => new FakeElement(), createTextNode: () => new FakeElement(),
    }));
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
    vi.stubGlobal("navigator", { clipboard: {
      writeText: (text: string) => new Promise<void>((resolve) => { copied.push(text); finishCopy = resolve; }),
    } });
    vi.spyOn(console, "debug").mockImplementation(() => {});
  });
  afterEach(() => {
    held = null;
    render(null, root as unknown as Element);
    peer.destroy();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("deletes the selected block after the peer adds a line above it", async () => {
    await open(["first", "mine", "last"]);
    await select(1);
    addAt(0, "new");
    await settle();
    expect(selected()).toEqual(["mine"]);
    press("Delete");
    await expectBoth(["new", "first", "last"]);
  });

  it("deletes the selected block after the peer removes a line above it", async () => {
    await open(["first", "mine", "last"]);
    await select(1);
    removeAt(0);
    await settle();
    expect(selected()).toEqual(["mine"]);
    press("Delete");
    await expectBoth(["last"]);
  });

  describe.each(["Delete", "cut"])("%s with consecutive identical blocks", (action) => {
    it.each(["adds", "removes"])("keeps the other IDs when the peer %s a line above", async (change) => {
      await open(["first", "same", "same", "same", "last"]);
      const target = peer.order.get(2);
      await select(2);
      if (change === "adds") addAt(1, "same");
      else removeAt(0);
      await settle();

      const before = peer.order.toArray();
      expect(editor().blockIds).toEqual(before);
      expect([...editor().selectedBlocks]).toEqual([before.indexOf(target)]);
      const remaining = before.filter((id) => id !== target);
      const blocks = remaining.map((id) => peer.blockContents.get(id)!);

      if (action === "cut") {
        press("x", { ctrlKey: true });
        finishCopy?.();
        expect(copied).toEqual(["same"]);
      } else {
        press("Delete");
      }
      await expectBoth(blocks);
      expect(editor().blockIds).toEqual(remaining);
      expect(peer.order.toArray()).toEqual(remaining);
      expect(peer.blockContents.has(target)).toBe(false);
    });
  });

  it("deletes the selected block after the peer moves it", async () => {
    await open(["first", "mine", "last"]);
    await select(1);
    reorder(1, 3);
    await settle();
    expect(editor().blocks).toEqual(["first", "last", "mine"]);
    expect(selected()).toEqual(["mine"]);
    press("Delete");
    await expectBoth(["first", "last"]);
  });

  it("follows the selection through several changes that arrive before the next render", async () => {
    await open(["first", "a", "b", "last"]);
    await select(1, 2);
    const messages: (() => void)[] = held = [];
    addAt(0, "new 1");
    addAt(0, "new 2");
    removeAt(2);
    held = null;
    messages.forEach((deliver) => deliver());
    await settle();
    expect(selected()).toEqual(["a", "b"]);
    press("Backspace");
    await expectBoth(["new 2", "new 1", "last"]);
  });

  it("keeps the peer's line when Delete comes right after it is shown", async () => {
    await open(["first", "mine", "last"]);
    await select(1);
    const messages: (() => void)[] = held = [];
    addAt(0, "new");
    held = null;
    messages.forEach((deliver) => deliver());
    await Promise.resolve();
    await Promise.resolve();
    expect(editor().blocks).toEqual(["new", "first", "mine", "last"]);
    press("Delete");
    await expectBoth(["new", "first", "last"]);
  });

  it("cuts only the selected block, even if a line arrives while copying", async () => {
    await open(["first", "mine", "last"]);
    await select(1);
    addAt(0, "new 1");
    await settle();
    press("x", { ctrlKey: true });
    await task();
    addAt(0, "new 2");
    await settle();
    finishCopy?.();
    await expectBoth(["new 2", "new 1", "first", "last"]);
    expect(copied).toEqual(["mine"]);
  });

  it("does not select or delete a line the peer adds inside the selection", async () => {
    await open(["first", "a", "b", "last"]);
    await select(1, 2);
    addAt(2, "new");
    await settle();
    expect(selected()).toEqual(["a", "b"]);
    press("Delete");
    await expectBoth(["first", "new", "last"]);
    undo!();
    await expectBoth(["first", "a", "new", "b", "last"]);
  });

  it("does not repeat the peer's line when a paste over such a selection is undone", async () => {
    await open(["first", "a", "b", "last"]);
    await select(1, 2);
    addAt(2, "new");
    await settle();
    document.dispatchEvent(Object.assign(new Event("paste", { cancelable: true }), {
      clipboardData: { getData: () => "pasted" },
    }));
    await expectBoth(["first", "pasted", "new", "last"]);
    addAt(4, "later");
    await settle();
    undo!();
    await settle();
    expect(editor().blocks.filter((block) => block === "new")).toHaveLength(1);
    expect(editor().blocks).toEqual(expect.arrayContaining(["a", "b", "later"]));
  });

  it("drops the selection when the peer removes the block itself", async () => {
    await open(["first", "mine", "last"]);
    await select(1);
    removeAt(1);
    await settle();
    expect(selected()).toEqual([]);
    press("Delete");
    await expectBoth(["first", "last"]);
  });

  it("extends from the same blocks after the peer adds a line above", async () => {
    await open(["first", "a", "b", "c"]);
    await select(1, 2);
    addAt(0, "new");
    await settle();
    press("ArrowDown", { shiftKey: true });
    await settle();
    expect(selected()).toEqual(["a", "b", "c"]);
  });

  it("extends from what is left when the peer removes the first selected block", async () => {
    await open(["first", "a", "b", "c"]);
    await select(1, 2);
    removeAt(1);
    await settle();
    expect(selected()).toEqual(["b"]);
    press("ArrowDown", { shiftKey: true });
    await settle();
    expect(selected()).toEqual(["b", "c"]);
  });

  it("measures Shift+click from the block last clicked", async () => {
    await open(["first", "a", "b"]);
    editor().onActivate(1);
    await settle();
    editor().onDeactivate();
    await settle();
    addAt(0, "new");
    await settle();
    editor().onShiftSelectBlock(3);
    await settle();
    expect(selected()).toEqual(["a", "b"]);
  });

  describe("leaving a block while the peer is in an empty one", () => {
    /** The peer goes into a block, as its own useCollab reports it. */
    const enter = (id: string) => peer.setLocalActiveBlock(peer.order.toArray().indexOf(id), id);
    const type = (id: string, value: string) => peer.transact(() => { peer.blockContents.set(id, value); });
    async function edit(index: number) {
      editor().onActivate(index);
      await settle();
    }

    it("keeps the peer's editor open when its editing announcement is delayed", async () => {
      await open(["mine"]);
      addAt(1, "");
      await edit(0);
      const id = peer.order.get(1);
      const delayed: (() => void)[] = [];
      held = delayed;
      enter(id);
      held = null;
      expect(delayed.length).toBeGreaterThan(0);

      editor().onDeactivate();
      await settle();
      expect(peer.order.toArray()[1]).toBe(id);
      delayed.forEach(deliver => deliver());
      type(id, "typed");
      await expectBoth(["mine", "typed"]);
    });

    it("keeps all empty blocks while the peer could switch between them", async () => {
      await open(["mine"]);
      addAt(1, ""); addAt(2, ""); addAt(3, ""); addAt(4, "last");
      await settle();
      const id = peer.order.get(2);
      enter(id);
      await edit(0);
      editor().onDeactivate();
      await expectBoth(["mine", "", "", "", "last"]);
      expect(peer.order.get(2)).toBe(id);
      type(id, "typed");
      await expectBoth(["mine", "", "typed", "", "last"]);
    });

    it("keeps it when blocks were just added above it, before the peer could say where it is now", async () => {
      await open(["mine"]);
      addAt(1, "");
      await settle();
      const id = peer.order.get(1);
      enter(id);
      await edit(0);
      editor().onInsertBlocksAfter(0, ["one", "two"], false);
      await task();
      editor().onDeactivate();
      await expectBoth(["mine", "one", "two", ""]);
      expect(peer.order.get(3)).toBe(id);
    });

    it("keeps it when the peer's version sends only the index", async () => {
      await open(["mine"]);
      addAt(1, "");
      peer.setLocalActiveBlock(1);
      await edit(0);
      editor().onDeactivate();
      await expectBoth(["mine", ""]);
    });

    it("resumes pruning after the peer disconnects", async () => {
      await open(["mine"]);
      addAt(1, "");
      await settle();
      enter(peer.order.get(1));
      await settle();
      peer.setLocalActiveBlock(null);
      await edit(0);
      mocks.connected = false;
      editor().onDeactivate();
      await settle();
      expect(editor().blocks).toEqual(["mine"]);
    });
  });

  describe("dragging a block while the peer changes the note", () => {
    let data: Record<string, string>;
    const dataTransfer = () => ({ types: Object.keys(data), files: [], setData: (type: string, value: string) => { data[type] = value; }, getData: (type: string) => data[type] ?? "" });
    beforeEach(() => { mocks.rows = true; data = {}; });

    const fire = (target: FakeElement, type: string, clientY = 0) =>
      target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { dataTransfer: dataTransfer(), clientY }));
    const drag = (index: number) => fire(root.all("block-drag-handle")[index], "dragstart");
    /** Drops over the upper or lower half of a row. */
    const dropOn = (index: number, half: "before" | "after") => fire(root.all("block-row")[index], "drop", half === "before" ? 1 : 9);

    it("moves the block that was picked up after a line is added above it", async () => {
      await open(["first", "mine", "last"]);
      const id = peer.order.get(1);
      drag(1);
      addAt(0, "new");
      await settle();
      dropOn(3, "after");
      await expectBoth(["new", "first", "last", "mine"]);
      expect(peer.order.get(3)).toBe(id);
    });

    it("moves the block that was picked up after a line is removed above it", async () => {
      await open(["first", "mine", "middle", "last"]);
      drag(1);
      removeAt(0);
      await settle();
      dropOn(2, "after");
      await expectBoth(["middle", "last", "mine"]);
    });

    it("tells identical blocks apart", async () => {
      await open(["same", "same", "same", "last"]);
      const id = peer.order.get(1);
      drag(1);
      addAt(0, "same");
      await settle();
      dropOn(4, "after");
      await expectBoth(["same", "same", "same", "last", "same"]);
      expect(peer.order.get(4)).toBe(id);
    });

    it("moves nothing when the peer removed the block", async () => {
      await open(["first", "mine", "last"]);
      drag(1);
      removeAt(1);
      await settle();
      dropOn(0, "before");
      await expectBoth(["first", "last"]);
    });

    it("moves the block that was picked up before the peer came online", async () => {
      mocks.connected = false;
      await open(["first", "mine", "last"]);
      addAt(0, "new");
      drag(1);
      mocks.connected = true;
      editor().onClearSelection();
      await settle();
      expect(editor().blocks).toEqual(["new", "first", "mine", "last"]);
      dropOn(3, "after");
      await expectBoth(["new", "first", "last", "mine"]);
    });

    it("ignores a number dropped from elsewhere", async () => {
      await open(["first", "mine", "last"]);
      data["text/plain"] = "0";
      dropOn(2, "after");
      await expectBoth(["first", "mine", "last"]);
      drag(1);
      fire(root.all("block-drag-handle")[1], "dragend");
      dropOn(2, "after");
      await expectBoth(["first", "mine", "last"]);
    });
  });

  describe("adding a file while the peer changes the note", () => {
    let finish: () => void;
    beforeEach(() => {
      mocks.rows = true;
      const converted = new Promise<{ markdown: string }>((resolve) => { finish = () => resolve({ markdown: "image" }); });
      mocks.toMarkdown = () => converted;
    });
    const file = {} as File;
    const paste = (index: number) => pasteInto[index](file);
    const dropFile = (target: FakeElement, clientY: number) => target.dispatchEvent(
      Object.assign(new Event("drop", { cancelable: true }), { dataTransfer: { types: ["Files"], files: [file] }, clientY }));

    it.each(["adds", "removes"])("pastes below the same block when the peer %s a line above", async (change) => {
      await open(["first", "mine", "last"]);
      paste(1);
      if (change === "adds") addAt(0, "new");
      else removeAt(0);
      await settle();
      finish();
      await expectBoth(change === "adds" ? ["new", "first", "mine", "image", "last"] : ["mine", "image", "last"]);
    });

    it.each([[1, "before"], [9, "after"]] as const)("drops beside the same block (y %i, %s)", async (y, half) => {
      await open(["first", "mine", "last"]);
      dropFile(root.all("block-row")[1], y);
      addAt(0, "new");
      addAt(2, "between");
      await settle();
      finish();
      await expectBoth(half === "before"
        ? ["new", "first", "between", "image", "mine", "last"]
        : ["new", "first", "between", "mine", "image", "last"]);
    });

    it("keeps the empty block a peer inserts just before the drop target during conversion", async () => {
      await open(["first", "target", "last"]);
      dropFile(root.all("block-row")[1], 1);
      addAt(1, "");
      const id = peer.order.get(1);
      await settle();
      finish();
      await expectBoth(["first", "", "image", "target", "last"]);
      expect(peer.order.get(1)).toBe(id);
    });

    it("keeps the empty block above a removed paste target", async () => {
      await open(["", "target", "last"]);
      const id = peer.order.get(0);
      paste(1);
      removeAt(1);
      await settle();
      finish();
      await expectBoth(["", "image", "last"]);
      expect(peer.order.get(0)).toBe(id);
    });

    it("preserves a paste target the peer cleared during conversion", async () => {
      await open(["first", "target", "last"]);
      const id = peer.order.get(1);
      paste(1);
      peer.transact(() => { peer.blockContents.set(id, ""); });
      await settle();
      finish();
      await expectBoth(["first", "", "image", "last"]);
      expect(peer.order.get(1)).toBe(id);
    });

    it("still fills the original empty paste target", async () => {
      await open(["first", "", "last"]);
      paste(1);
      finish();
      await expectBoth(["first", "image", "last"]);
    });

    it("keeps what both typed in the meantime", async () => {
      await open(["first", "mine", "last"]);
      dropFile(root.all("block-editor")[0], 0);
      peer.transact(() => { peer.blockContents.set(peer.order.get(0), "first, edited"); });
      await settle();
      editor().onChange(1, "mine, edited");
      await settle();
      finish();
      await expectBoth(["first, edited", "mine, edited", "last", "image"]);
    });

    it("lands where the block was when the peer removed it", async () => {
      await open(["first", "mine", "last"]);
      paste(1);
      removeAt(1);
      await settle();
      finish();
      await expectBoth(["first", "image", "last"]);
    });

    it("leaves an empty block to the peer who opened it", async () => {
      await open(["first", "", "last"]);
      const id = peer.order.get(1);
      paste(1);
      peer.setLocalActiveBlock(1, id);
      await settle();
      finish();
      await expectBoth(["first", "", "image", "last"]);
      expect(peer.order.get(1)).toBe(id);
    });

    it("does not put it, or the old note, into a note opened meanwhile", async () => {
      await open(["first", "mine", "last"]);
      paste(1);
      handle!.newNote(null);
      await settle();
      finish();
      await settle();
      expect(editor().blocks).toEqual([""]);
      expect(theirs()).toEqual(["first", "mine", "last"]);
      expect(toasts).toEqual(["blockEditor.filesNotInserted"]);
    });
  });
});
