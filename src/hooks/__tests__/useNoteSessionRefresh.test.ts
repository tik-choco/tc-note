import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteMeta } from "../../lib/mistlib";

const harness = vi.hoisted(() => {
  type Slot = { value?: unknown; deps?: unknown[]; cleanup?: () => void };
  let slots: Slot[] = [];
  let cursor = 0;
  return {
    reset() { for (const slot of slots) slot.cleanup?.(); slots = []; cursor = 0; },
    begin() { cursor = 0; },
    useState<T>(initial: T | (() => T)): [T, (value: T | ((previous: T) => T)) => void] {
      const position = cursor++;
      if (!slots[position]) slots[position] = { value: typeof initial === "function" ? (initial as () => T)() : initial };
      return [slots[position].value as T, (value) => {
        const previous = slots[position].value as T;
        slots[position].value = typeof value === "function" ? (value as (previous: T) => T)(previous) : value;
      }];
    },
    useRef<T>(value: T): { current: T } {
      const position = cursor++;
      if (!slots[position]) slots[position] = { value: { current: value } };
      return slots[position].value as { current: T };
    },
    useCallback<T>(value: T, deps: unknown[]): T {
      const position = cursor++;
      const old = slots[position];
      if (old?.deps && deps.length === old.deps.length && deps.every((item, index) => Object.is(item, old.deps![index]))) {
        return old.value as T;
      }
      slots[position] = { value, deps };
      return value;
    },
    useEffect(effect: () => void | (() => void), deps: unknown[]) {
      const position = cursor++;
      const old = slots[position];
      if (old?.deps && deps.length === old.deps.length && deps.every((value, index) => Object.is(value, old.deps![index]))) return;
      old?.cleanup?.();
      const cleanup = effect();
      slots[position] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
    },
  };
});
vi.mock("preact/hooks", () => ({ useState: harness.useState, useRef: harness.useRef,
  useEffect: harness.useEffect, useCallback: harness.useCallback }));

const persistence = vi.hoisted(() => ({ listNotes: vi.fn(), loadNote: vi.fn(), saveNote: vi.fn(), setNoteFolder: vi.fn() }));
vi.mock("../../lib/mistlib", () => persistence);
vi.mock("../../lib/noteDocExport", () => ({ schedulePublishNoteDocIndex: vi.fn() }));

vi.mock("../useAppSettings", async () => {
  const { translate } = await import("../../lib/i18n");
  return {
    useAppSettings: () => ({ language: "en" }),
    useT: () => (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("en", key, params),
  };
});
vi.mock("../../components/LivePreviewEditor", () => ({ LivePreviewEditor: vi.fn() }));
vi.mock("../../components/MermaidBlock", () => ({ MermaidBlock: vi.fn() }));
vi.mock("dompurify", () => ({ default: { addHook: vi.fn() } }));

import { Block } from "../../components/Block";
import { StatusBar } from "../../components/StatusBar";
import { createBlockActions } from "../../lib/blockActions";
import { useNoteSession } from "../useNoteSession";
import { notifyNoteChange } from "../../lib/noteChanges";

let storedNotes: NoteMeta[];
let body: string;

function renderSession() {
  harness.begin();
  return useNoteSession(storedNotes, vi.fn());
}

async function openNote() {
  const initial = renderSession();
  await initial.selectNote("n");
  return renderSession();
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  const fakeWindow = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("localStorage", { setItem: vi.fn() });
  storedNotes = [{ id: "n", title: "Title", cid: "old", updatedAt: 1, favorite: false, preview: "old", folderId: null }];
  body = "old body";
  persistence.listNotes.mockReset().mockImplementation(() => storedNotes);
  persistence.loadNote.mockReset().mockImplementation(async () => body);
  persistence.saveNote.mockReset().mockResolvedValue(storedNotes[0]);
});

afterEach(() => {
  harness.reset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("saves the first block as a new note and shows its updated status", async () => {
  const [template] = storedNotes;
  storedNotes = [];
  persistence.saveNote.mockImplementation(async (id: string, title: string, markdown: string) => {
    const note = { ...template, id, title, preview: markdown, updatedAt: Date.now() };
    storedNotes = [note];
    return note;
  });

  function renderBlock() {
    const session = renderSession();
    const actions = createBlockActions(session);
    return Block({
      index: 0,
      text: session.blocksSnapshot[0],
      active: session.activeBlockIndex === 0,
      onActivate: () => session.setActiveBlockIndex(0),
      onChange: (value) => actions.updateBlock(0, value),
      onDeactivate: actions.deactivateBlock,
      onSplit: (cursor, paste) => actions.splitBlockAtCursor(0, cursor, paste),
      onMergeIntoPrevious: () => actions.mergeIntoPrevious(0),
    });
  }

  function displayedStatus() {
    const session = renderSession();
    const activeMeta = storedNotes.find((note) => note.id === session.activeId);
    return StatusBar({ activeMeta, isFirstNote: storedNotes.length === 0, markdownChars: session.content.length }).props.children[0];
  }

  expect(displayedStatus()).toBe(false);
  const blank = renderBlock();
  expect(blank.props.children).toBe("\u00a0");
  await vi.advanceTimersByTimeAsync(800);
  expect(persistence.saveNote).not.toHaveBeenCalled();

  blank.props.onClick();
  renderBlock().props.onChange("My first note");
  const edited = renderSession();
  await vi.advanceTimersByTimeAsync(800);

  expect(persistence.saveNote).toHaveBeenCalledExactlyOnceWith(edited.activeId, "My first note", "My first note");
  expect(storedNotes).toHaveLength(1);
  expect(renderSession().status).toBe("saved");
  expect(displayedStatus().props.children[0].props.children).toMatch(/^Updated/);
});

it("retries the active note immediately using the latest edits", async () => {
  const session = await openNote();
  persistence.saveNote.mockRejectedValueOnce(new Error("disk full"));
  session.setContent("first draft");
  renderSession();
  await vi.advanceTimersByTimeAsync(800);

  const failed = renderSession();
  expect(failed.status).toBe("save-error:Error: disk full");
  expect(failed.content).toBe("first draft");

  failed.setContent("revised draft");
  renderSession().retrySave();
  await vi.advanceTimersByTimeAsync(0);

  expect(persistence.saveNote).toHaveBeenNthCalledWith(2, "n", "Title", "revised draft");
  expect(renderSession().status).toBe("saved");
  await vi.advanceTimersByTimeAsync(800);
  expect(persistence.saveNote).toHaveBeenCalledTimes(2);
});

it("explains a note whose body cannot be loaded and opens it on a later retry", async () => {
  persistence.loadNote.mockRejectedValue(new Error("No reachable peers"));
  const failed = await openNote();
  expect(failed.activeId).not.toBe("n");
  expect(failed.loadFailure).toEqual({ id: "n", title: "Title", detail: "Error: No reachable peers" });

  const retry = failed.openNote("n");
  await settle();
  expect(renderSession().loadFailure?.id).toBe("n");
  expect(await retry).toBe(false);

  persistence.loadNote.mockResolvedValue("old body");
  expect(await renderSession().openNote("n")).toBe(true);
  const opened = renderSession();
  expect(opened).toMatchObject({ activeId: "n", content: "old body", loadFailure: null, status: "" });
  expect(persistence.saveNote).not.toHaveBeenCalled();
});

it("drops the load failure when it is closed or another note is started", async () => {
  persistence.loadNote.mockRejectedValue(new Error("No reachable peers"));
  (await openNote()).closeLoadFailure();
  expect(renderSession()).toMatchObject({ loadFailure: null, status: "" });

  await renderSession().openNote("n");
  expect(renderSession().loadFailure).not.toBeNull();
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  await renderSession().startNewNote();
  expect(renderSession().loadFailure).toBeNull();
});

describe("note session refresh", () => {
  it("refreshes a clean open note after a vault restore without autosaving it", async () => {
    await openNote();
    storedNotes = [{ ...storedNotes[0], cid: "new", updatedAt: 2 }];
    body = "restored body";
    notifyNoteChange("vault");
    await settle();
    const session = renderSession();
    expect(session.title).toBe("Title");
    expect(session.content).toBe("restored body");
    expect(session.blocksSnapshot).toEqual(["restored body"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(persistence.saveNote).not.toHaveBeenCalled();
  });

  it("keeps unsaved edits when a restore arrives", async () => {
    const session = await openNote();
    session.setContent("typing");
    storedNotes = [{ ...storedNotes[0], cid: "new", updatedAt: 2 }];
    body = "restored body";
    notifyNoteChange("vault");
    await settle();
    expect(renderSession().content).toBe("typing");
    await vi.advanceTimersByTimeAsync(800);
    expect(persistence.saveNote).toHaveBeenCalledWith("n", "Title", "typing");
  });

  it("does not overwrite edits made while the restored body is loading", async () => {
    const session = await openNote();
    storedNotes = [{ ...storedNotes[0], cid: "new", updatedAt: 2 }];
    let resolve!: (value: string) => void;
    persistence.loadNote.mockImplementationOnce(() => new Promise<string>((done) => { resolve = done; }));
    notifyNoteChange("vault");
    session.setContent("typing");
    resolve("restored body");
    await settle();
    expect(renderSession().content).toBe("typing");
  });

  it("opens a blank note when the clean active note was deleted", async () => {
    const session = await openNote();
    storedNotes = [];
    notifyNoteChange("vault");
    const refreshed = renderSession();
    expect(refreshed.activeId).not.toBe(session.activeId);
    expect(refreshed.content).toBe("");
    await vi.advanceTimersByTimeAsync(1000);
    expect(persistence.saveNote).not.toHaveBeenCalled();
  });
});


describe("wiki link persistence", () => {
  it("updates both self-links and other notes before navigating to a rewritten note", async () => {
    const target = storedNotes[0];
    const source = { ...target, id: "source", title: "Source", cid: "source-body" };
    storedNotes = [target, source];
    const bodies = new Map([["n", "See [[Title]]."], ["source", "See [[Title|the note]]."]]);
    persistence.loadNote.mockImplementation(async (id: string) => bodies.get(id));
    persistence.saveNote.mockImplementation(async (id: string, title: string, markdown: string) => {
      bodies.set(id, markdown);
      const meta = { ...storedNotes.find((note) => note.id === id)!, title, cid: markdown };
      storedNotes = storedNotes.map((note) => note.id === id ? meta : note);
      return meta;
    });

    const session = await openNote();
    session.setTitle("Renamed");
    await session.selectNote("source");

    expect(persistence.saveNote).toHaveBeenNthCalledWith(1, "n", "Renamed", "See [[Renamed]].");
    expect(persistence.saveNote).toHaveBeenNthCalledWith(2, "source", "Source", "See [[Renamed|the note]].", source);
    expect(renderSession().content).toBe("See [[Renamed|the note]].");
  });
});

it("opens another note after a rename while a third note's body never arrives", async () => {
  const [template] = storedNotes;
  storedNotes = [template, { ...template, id: "other", title: "Other" }, { ...template, id: "missing", title: "Missing" }];
  persistence.loadNote.mockImplementation((id: string) =>
    id === "missing" ? new Promise<string>(() => {}) : Promise.resolve(id === "other" ? "see [[Title]]" : body));
  persistence.saveNote.mockImplementation(async (id: string, title: string, markdown: string) => {
    const note = { ...template, id, title, cid: markdown };
    storedNotes = storedNotes.map((item) => (item.id === id ? note : item));
    return note;
  });
  const session = await openNote();
  session.setTitle("Renamed");
  const opened = renderSession().openNote("other");
  await vi.advanceTimersByTimeAsync(1500);

  await expect(Promise.race([opened, Promise.resolve("still waiting")])).resolves.toBe(true);
  expect(renderSession().activeId).toBe("other");
  expect(persistence.saveNote).toHaveBeenCalledWith("other", "Other", "see [[Renamed]]", expect.anything());
});
