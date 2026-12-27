import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_LAYOUT,
  WINDOW_IDS,
  WINDOW_LAYOUT_KEY,
  computeLayout,
  dropTarget,
  hasWindow,
  insertWindow,
  loadWindowLayout,
  moveWindow,
  neighborWindow,
  openWindow,
  parseWindowLayout,
  removeWindow,
  saveWindowLayout,
  setRatio,
  snapRatio,
  swapWindows,
  type LayoutNode,
} from "../windowLayout";

// The arrangement most of these edits are described against.
const tree: LayoutNode = {
  dir: "row", ratio: 0.18, a: { id: "files" },
  b: { dir: "row", ratio: 0.695, a: { id: "note" }, b: { dir: "col", ratio: 0.62, a: { id: "review" }, b: { id: "ai" } } },
};
const files = { id: "files" } as const;
const note = { id: "note" } as const;
const ai = { id: "ai" } as const;
const review = { id: "review" } as const;
const history = { id: "history" } as const;
const pair = { dir: "row", ratio: 0.2, a: files, b: note } as const;

describe("computeLayout", () => {
  it("lays out the default panes and parent split boxes in fractions", () => {
    const { panes, sashes } = computeLayout(tree);
    expect(panes.files).toEqual({ x: 0, y: 0, w: 0.18, h: 1 });
    expect(panes.note).toEqual({ x: 0.18, y: 0, w: expect.closeTo(0.5699, 8), h: 1 });
    const right = { x: expect.closeTo(0.7499, 8), w: expect.closeTo(0.2501, 8) };
    expect(panes.review).toEqual({ ...right, y: 0, h: 0.62 });
    expect(panes.ai).toEqual({ ...right, y: 0.62, h: 0.38 });
    expect(panes.history).toBeUndefined();
    expect(sashes).toEqual([
      { path: "", dir: "row", box: { x: 0, y: 0, w: 1, h: 1 }, ratio: 0.18 },
      { path: "b", dir: "row", box: { x: 0.18, y: 0, w: expect.closeTo(0.82, 8), h: 1 }, ratio: 0.695 },
      { path: "bb", dir: "col", box: { ...right, y: 0, h: 1 }, ratio: 0.62 },
    ]);
    expect(computeLayout(null)).toEqual({ panes: {}, sashes: [] });
  });
});

describe("tree edits", () => {
  it("collapses the removed window's split and preserves other branches", () => {
    expect(removeWindow(pair, "files")).toBe(note);
    expect(removeWindow(note, "note")).toBeNull();
    expect(removeWindow(null, "note")).toBeNull();
    expect(removeWindow(tree, "history")).toBe(tree);
    const updated = removeWindow(tree, "ai");
    expect(hasWindow(updated, "ai")).toBe(false);
    expect(computeLayout(updated).panes.review?.h).toBe(1);
    expect(hasWindow(tree, "ai")).toBe(true);
  });

  it.each([
    ["left", "row", history, note],
    ["right", "row", note, history],
    ["top", "col", history, note],
    ["bottom", "col", note, history],
  ] as const)("inserts on the %s with equal halves", (side, dir, a, b) => {
    expect(insertWindow(pair, "note", "history", side)).toEqual({
      ...pair, b: { dir, ratio: 0.5, a, b },
    });
  });

  it("leaves the tree intact for an absent anchor or an existing id", () => {
    expect(insertWindow(pair, "review", "history", "left")).toBe(pair);
    expect(insertWindow(pair, "note", "files", "top")).toBe(pair);
    expect(insertWindow(null, "note", "files", "right")).toBeNull();
  });

  it("swaps ids across splits while keeping the geometry", () => {
    const swapped = swapWindows(tree, "files", "ai");
    const before = computeLayout(tree);
    const after = computeLayout(swapped);
    expect(after.sashes).toEqual(before.sashes);
    expect(after.panes).toEqual({ ...before.panes, files: before.panes.ai, ai: before.panes.files });
    expect(swapWindows(tree, "files", "files")).toBe(tree);
    expect(swapWindows(tree, "files", "history")).toBe(tree);
  });

  it("moves into the surviving tree or swaps depending on the action", () => {
    expect(moveWindow(pair, "files", { at: "note", action: "bottom" })).toEqual({
      dir: "col", ratio: 0.5, a: note, b: files,
    });
    expect(moveWindow(pair, "files", { at: "note", action: "swap" })).toEqual({ ...pair, a: note, b: files });
    expect(moveWindow(pair, "files", { at: "files", action: "top" })).toBe(pair);
    expect(moveWindow(pair, "files", { at: "history", action: "top" })).toBe(pair);
    expect(moveWindow(pair, "history", { at: "files", action: "top" })).toBe(pair);
  });

  it("sets only the ratio of the requested split", () => {
    expect(setRatio(pair, "", 0.35)).toEqual({ ...pair, ratio: 0.35 });
    expect(computeLayout(setRatio(tree, "bb", 0.8)).sashes.map(sash => sash.ratio)).toEqual([0.18, 0.695, 0.8]);
    expect(setRatio(pair, "b", 0.4)).toBe(pair);
    expect(setRatio(tree, "bx", 0.4)).toBe(tree);
    expect(setRatio(pair, "", 3)).toEqual({ ...pair, ratio: 0.9 });
    expect(setRatio(pair, "", NaN)).toEqual({ ...pair, ratio: 0.5 });
  });
});

describe("geometry for interaction", () => {
  it.each([
    [0.6, 0.5, "swap", { x: 0.2, y: 0, w: 0.8, h: 1 }],
    [0.25, 0.4, "left", { x: 0.2, y: 0, w: 0.4, h: 1 }],
    [1, 0.5, "right", { x: expect.closeTo(0.6, 8), y: 0, w: 0.4, h: 1 }],
    [0.6, 0.1, "top", { x: 0.2, y: 0, w: 0.8, h: 0.5 }],
    [0.6, 1, "bottom", { x: 0.2, y: 0.5, w: 0.8, h: 0.5 }],
    [0.3, 0.02, "top", { x: 0.2, y: 0, w: 0.8, h: 0.5 }],
  ] as const)("targets %s, %s as %s", (x, y, action, box) => {
    expect(dropTarget(pair, "files", x, y)).toEqual({ at: "note", action, box });
  });

  it("ignores the dragged pane, invalid coordinates, and empty layouts", () => {
    expect(dropTarget(pair, "files", 0.1, 0.5)).toBeNull();
    expect(dropTarget(pair, "files", 1.1, 0.5)).toBeNull();
    expect(dropTarget(pair, "files", 0.6, NaN)).toBeNull();
    expect(dropTarget(null, "files", 0.6, 0.5)).toBeNull();
  });

  it("snaps to the closest matching landmark within tolerance", () => {
    expect(snapRatio(0.33, 0.01)).toBe(1 / 3);
    expect(snapRatio(0.48, 0.02)).toBe(0.5);
    expect(snapRatio(0.67, 0.01)).toBe(2 / 3);
    expect(snapRatio(0.42, 0.15)).toBe(0.5);
    expect(snapRatio(0.42, 0.01)).toBe(0.42);
  });

  it.each([
    ["files", "right", "note"],
    ["note", "right", "review"],
    ["note", "left", "files"],
    ["review", "down", "ai"],
    ["ai", "up", "review"],
    ["ai", "left", "note"],
    ["note", "down", null],
    ["review", "right", null],
    ["history", "left", null],
  ] as const)("finds the neighbor %s %s by pane geometry", (id, direction, expected) => {
    expect(neighborWindow(tree, id, direction)).toBe(expected);
  });
});

describe("openWindow", () => {
  it.each(WINDOW_IDS)("can open %s as the only pane", id => {
    const only = openWindow(null, id);
    expect(only).toEqual({ id });
    expect(openWindow(only, id)).toBe(only);
  });

  it.each(["files", "note", "review", "ai"] as const)("restores %s to its position in the default tree", id => {
    expect(openWindow(removeWindow(tree, id), id)).toEqual(tree);
  });

  it("places note to the right of files and left of other panes if files is closed", () => {
    expect(openWindow(files, "note")).toEqual({ dir: "row", ratio: 0.18, a: files, b: note });
    expect(openWindow(review, "note")).toEqual({ dir: "row", ratio: 0.695, a: note, b: review });
    const nested: LayoutNode = { dir: "col", ratio: 0.5, a: files, b: ai };
    expect(openWindow(nested, "note")).toEqual({ ...nested, a: { dir: "row", ratio: 0.5, a: files, b: note } });
  });

  it("takes the note's space from the largest window when files is a narrow column elsewhere", () => {
    const filesRight: LayoutNode = { dir: "row", ratio: 0.8, a: review, b: files };
    const { panes } = computeLayout(openWindow(filesRight, "note"));
    expect(panes.note!.x).toBe(0);
    expect(panes.note!.w).toBeCloseTo(0.8 * 0.695);
    expect(panes.files!.w).toBeCloseTo(0.2);
  });

  it.each(["review", "ai", "history"] as const)("opens %s in a new right column when no related pane is open", id => {
    expect(openWindow(pair, id)).toEqual({ dir: "row", ratio: 0.75, a: pair, b: { id } });
  });

  it("puts history below the taller of AI and review", () => {
    expect(openWindow(review, "history")).toEqual({ dir: "col", ratio: 0.5, a: review, b: history });
    const { panes } = computeLayout(openWindow(tree, "history"));
    expect(panes.history).toEqual({ ...panes.review, y: 0.31 });
  });
});

describe("window layout storage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(["top", "left", "right", "bottom"])("preserves an intentionally empty layout with a %s bar", bar => {
    expect(parseWindowLayout(JSON.stringify({ tree: null, bar }))).toEqual({ tree: null, bar });
  });

  it("drops unknown and duplicate ids and collapses their splits", () => {
    const raw = {
      tree: {
        dir: "row", ratio: 0.3,
        a: { dir: "col", a: { id: "unknown" }, b: note },
        b: { dir: "row", a: note, b: history },
      },
      bar: "bottom",
    };
    expect(parseWindowLayout(JSON.stringify(raw))).toEqual({
      tree: { dir: "row", ratio: 0.3, a: note, b: history }, bar: "bottom",
    });
  });

  it.each([
    ["-2", 0.1], ["2", 0.9], ["1e400", 0.5], ["null", 0.5], ['"0.2"', 0.5], ["0.7", 0.7],
  ] as const)("normalizes a stored ratio of %s to %s", (raw, ratio) => {
    expect(parseWindowLayout(`{"tree":{"dir":"row","ratio":${raw},"a":{"id":"files"},"b":{"id":"note"}},"bar":"left"}`))
      .toEqual({ tree: { ...pair, ratio }, bar: "left" });
  });

  it.each([
    null, "", "{broken", "[]", "null", "{}",
    '{"bar":"left"}',
    '{"bar":"center","tree":null}',
    '{"bar":"top","tree":{"id":"unknown"}}',
    '{"bar":"top","tree":{"dir":"diagonal","a":{"id":"files"},"b":{"id":"note"}}}',
  ])("falls back for invalid stored data %s", raw => {
    expect(parseWindowLayout(raw)).toEqual(DEFAULT_LAYOUT);
  });

  it("guards against deeply nested stored trees", () => {
    let deep: LayoutNode = note;
    for (let i = 0; i < 100; i++) deep = { dir: "row", ratio: 0.5, a: files, b: deep };
    expect(parseWindowLayout(JSON.stringify({ tree: deep, bar: "right" }))).toEqual(DEFAULT_LAYOUT);
  });

  it("round-trips just the tree and bar under the layout key", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    });
    const state = { tree: pair, bar: "left", maximized: "files" } as const;
    expect(loadWindowLayout()).toEqual(DEFAULT_LAYOUT);
    saveWindowLayout(state);
    expect(data.get(WINDOW_LAYOUT_KEY)).toBe(JSON.stringify({ tree: pair, bar: "left" }));
    expect(loadWindowLayout()).toEqual({ tree: pair, bar: "left" });
  });

  it("works when storage cannot be accessed", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("Storage unavailable"); },
      setItem: () => { throw new Error("Storage unavailable"); },
    });
    expect(loadWindowLayout()).toEqual(DEFAULT_LAYOUT);
    expect(() => saveWindowLayout(DEFAULT_LAYOUT)).not.toThrow();
  });

  it("opens the PC folder beside the note without moving the other windows", () => {
    const before = computeLayout(DEFAULT_LAYOUT.tree).panes;
    const { panes } = computeLayout(openWindow(DEFAULT_LAYOUT.tree, "pcfolder"));
    expect(panes.pcfolder!.w).toBeCloseTo(before.note!.w / 2);
    expect(panes.pcfolder!.x).toBeCloseTo(panes.note!.x + panes.note!.w);
    expect({ ...panes, note: undefined, pcfolder: undefined }).toEqual({ ...before, note: undefined, pcfolder: undefined });
  });
});
