import { describe, expect, it } from "vitest";
import { closeTab, mergePanes, moveTab, openPanes, paneOf, parseNotePanes, pruneTabs, removePane, showDoc, type NotePanes } from "../notePanes";
import { findQuote } from "../noteQuote";

const one: NotePanes = { focused: "note", panes: { note: { tabs: ["a", "b", "c"], active: "b" } } };
const two: NotePanes = { focused: "note2", panes: { note: { tabs: ["a", "b"], active: "a" }, note2: { tabs: ["file:c"], active: "file:c" } } };

describe("note panes", () => {
  it("replaces the active tab, or adds one beside it", () => {
    expect(showDoc(one, "note", "d", false).panes.note).toEqual({ tabs: ["a", "d", "c"], active: "d" });
    expect(showDoc(one, "note", "d", true).panes.note).toEqual({ tabs: ["a", "b", "d", "c"], active: "d" });
    expect(showDoc(one, "note", "c", false).panes.note).toEqual({ tabs: ["a", "b", "c"], active: "c" });
    expect(showDoc(one, "note", "b", true)).toBe(one);
  });

  it("hands a closed tab over to its neighbour and closes an emptied pane", () => {
    expect(closeTab(one, "note", "b").panes.note).toEqual({ tabs: ["a", "c"], active: "c" });
    expect(closeTab(one, "note", "a").panes.note).toEqual({ tabs: ["b", "c"], active: "b" });
    const closed = closeTab(two, "note2", "file:c");
    expect(openPanes(closed)).toEqual(["note"]);
    expect(closed.focused).toBe("note");
    const last = { focused: "note", panes: { note: { tabs: ["a"], active: "a" } } } as const;
    expect(closeTab({ ...last, panes: { note: { tabs: ["a"], active: "a" } } }, "note", "a").panes.note).toEqual({ tabs: [], active: null });
  });

  it("reorders tabs and moves them between panes without duplicates", () => {
    expect(moveTab(one, "a", "note", 3).panes.note?.tabs).toEqual(["b", "c", "a"]);
    expect(moveTab(one, "c", "note", 0).panes.note?.tabs).toEqual(["c", "a", "b"]);
    const moved = moveTab(two, "a", "note2", 0);
    expect(moved).toEqual({ focused: "note2", panes: { note: { tabs: ["b"], active: "b" }, note2: { tabs: ["a", "file:c"], active: "a" } } });
    const split = moveTab(one, "b", "note2");
    expect(split.panes).toEqual({ note: { tabs: ["a", "c"], active: "c" }, note2: { tabs: ["b"], active: "b" } });
    expect(paneOf(split, "b")).toBe("note2");
  });

  it("merges panes and keeps the moved tab in view", () => {
    expect(mergePanes(two, "note2", "note")).toEqual({ focused: "note", panes: { note: { tabs: ["a", "b", "file:c"], active: "file:c" } } });
    expect(removePane(two, "note2").focused).toBe("note");
  });

  it("drops tabs that no longer exist, except the visible one", () => {
    expect(pruneTabs(one, ref => ref === "a").panes.note).toEqual({ tabs: ["a", "b"], active: "b" });
    expect(pruneTabs(one, () => true)).toBe(one);
  });

  it("restores only valid stored tabs", () => {
    const raw = { focused: "note2", panes: { note: { tabs: ["a", "gone", 3, "a"], active: "gone" }, note2: { tabs: ["a"], active: "a" }, other: { tabs: ["a"] } } };
    expect(parseNotePanes(raw, ref => ref !== "gone")).toEqual({ focused: "note", panes: { note: { tabs: ["a"], active: "a" } } });
    expect(parseNotePanes(null, () => true)).toEqual({ focused: "note", panes: { note: { tabs: [], active: null } } });
  });
});

describe("findQuote", () => {
  it("ignores spacing, width and Markdown marks", () => {
    const text = "導入。\nモデルは ＡＢＣ を 使う。終わり";
    const found = findQuote(text, "**ABC** を使う");
    expect(found && text.slice(found.start, found.end)).toBe("ＡＢＣ を 使う");
    expect(findQuote(text, "ない文")).toBeNull();
    expect(findQuote(text, "  ")).toBeNull();
  });
});
