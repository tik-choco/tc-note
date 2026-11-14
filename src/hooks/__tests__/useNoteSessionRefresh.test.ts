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
