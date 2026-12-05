import { describe, expect, it } from "vitest";
import {
  isAtBlockStart,
  isAtomicBlock,
  isInsideOpenFence,
  mergeBlockText,
  scaffoldCaret,
  splitBlockText,
} from "../blockEditing";

describe("isInsideOpenFence", () => {
  it("keeps Enter inside an unclosed code or math fence", () => {
    expect(isInsideOpenFence("```js\nconst a = 1;")).toBe(true);
    expect(isInsideOpenFence("$$\nx")).toBe(true);
  });

  it("is false outside a fence or after it closes", () => {
    expect(isInsideOpenFence("plain text")).toBe(false);
    expect(isInsideOpenFence("```\ncode\n```")).toBe(false);
    // $$ inside code is literal.
    expect(isInsideOpenFence("```\n$$\n```")).toBe(false);
  });
});

describe("mergeBlockText", () => {
  it("joins two paragraphs and reports the seam", () => {
    expect(mergeBlockText("hello", "world")).toEqual({ text: "helloworld", caret: 5 });
  });

  it("refuses to glue text onto blocks it would break", () => {
    expect(mergeBlockText("```\ncode\n```", "text")).toBeNull();
    expect(mergeBlockText("text", "| a |\n| --- |")).toBeNull();
    expect(mergeBlockText("---", "text")).toBeNull();
  });

  it("removes an empty side instead of refusing", () => {
    expect(mergeBlockText("```\ncode\n```", "")).toEqual({ text: "```\ncode\n```", caret: 12 });
    expect(mergeBlockText("", "# Title")).toEqual({ text: "# Title", caret: 0 });
  });

  it("keeps list items and quotes on their own lines", () => {
    expect(mergeBlockText("- one", "- two")).toEqual({ text: "- one\n- two", caret: 6 });
    expect(mergeBlockText("> one", "> two")).toEqual({ text: "> one\n> two", caret: 6 });
  });

  it("drops a heading marker joined into the line above", () => {
    expect(mergeBlockText("intro ", "## Title")).toEqual({ text: "intro Title", caret: 6 });
  });
});

describe("splitBlockText", () => {
  it("splits at the cursor", () => {
    expect(splitBlockText("ab", 1)).toEqual({ before: "a", after: "b", caret: 0 });
  });

  it("opens a line above a heading instead of stripping its level", () => {
    expect(splitBlockText("## Title", 3)).toEqual({ before: "", after: "## Title", caret: 3 });
  });
});

describe("block boundaries", () => {
  it("treats the position after a hidden heading marker as the start", () => {
    expect(isAtBlockStart("# Title", 0)).toBe(true);
    expect(isAtBlockStart("# Title", 2)).toBe(true);
    expect(isAtBlockStart("# Title", 3)).toBe(false);
    expect(isAtBlockStart("text", 1)).toBe(false);
  });

  it("recognises atomic blocks", () => {
    expect(isAtomicBlock("```mermaid\ngraph TD\n```")).toBe(true);
    expect(isAtomicBlock("a paragraph")).toBe(false);
  });

  it("puts the caret on the blank line of a new fence, else at the end", () => {
    expect(scaffoldCaret("```\n\n```")).toBe(4);
    expect(scaffoldCaret("$$\n\n$$")).toBe(3);
    expect(scaffoldCaret("## ")).toBe(3);
  });
});
