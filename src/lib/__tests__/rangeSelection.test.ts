import { describe, expect, it } from "vitest";
import { rangeText, replaceBlocks, replaceRange, undoRangeEdit } from "../rangeSelection";
import { isOutsideNoteBody } from "../util";

const blocks = ["first line", "middle", "last line"];
const range = { start: { index: 0, offset: 6 }, end: { index: 2, offset: 5 } };

describe("a selection across blocks", () => {
  it("copies the markdown between the two ends", () => {
    expect(rangeText(blocks, range)).toBe("line\n\nmiddle\n\nlast ");
  });

  it("deletes it and joins what is left, with the caret at the seam", () => {
    expect(replaceRange(blocks, range)).toEqual({ blocks: ["first line"], activeIndex: 0, caret: 6 });
  });

  it("pastes over it", () => {
    expect(replaceRange(blocks, range, "new\n\ntext ")).toEqual({
      blocks: ["first new", "text line"],
      activeIndex: 1,
      caret: 5,
    });
  });

  it("removes a whole code block without leaving fence fragments", () => {
    const withCode = ["intro", "```\ncode\n```", "outro"];
    const edit = replaceRange(withCode, { start: { index: 1, offset: 0 }, end: { index: 2, offset: 0 } });
    expect(edit.blocks).toEqual(["intro", "outro"]);
  });
});

describe("replaceBlocks", () => {
  it("replaces the selected blocks with the pasted paragraphs", () => {
    expect(replaceBlocks(["a", "b", "c"], [1], "x\n\ny")).toEqual({
      blocks: ["a", "x", "y", "c"],
      activeIndex: 2,
      caret: 1,
    });
  });
});

describe("undoRangeEdit", () => {
  const after = replaceRange(blocks, range).blocks;

  it("restores the note exactly when nothing changed since", () => {
    expect(undoRangeEdit(after, blocks, after, { from: 0, to: 2 })).toEqual(blocks);
  });

  it("keeps later typing and puts the removed blocks back", () => {
    expect(undoRangeEdit(["first line typed"], blocks, after, { from: 0, to: 2 })).toEqual([
      ...blocks,
      "first line typed",
    ]);
  });
});

describe("isOutsideNoteBody", () => {
  it("leaves keys aimed at fields and panels alone", () => {
    const inside = { closest: () => ({}) } as unknown as EventTarget;
    const body = { closest: () => null } as unknown as EventTarget;
    expect(isOutsideNoteBody(inside)).toBe(true);
    expect(isOutsideNoteBody(body)).toBe(false);
    expect(isOutsideNoteBody(null)).toBe(false);
  });
});
