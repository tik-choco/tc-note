import { describe, expect, it } from "vitest";
import { linePrefixChanges, shiftedCaret, shiftListItems } from "../listIndent";

// "|" marks the caret, or both ends of a selection.
function shift(marked: string, direction: 1 | -1): string | null {
  const from = marked.indexOf("|");
  const end = marked.lastIndexOf("|");
  const doc = marked.replaceAll("|", "");
  const to = end === from ? from : end - 1;
  const next = shiftListItems(doc, from, to, direction);
  if (next === null) return null;
  // The edits the editor applies must add up to the same text.
  let applied = doc;
  for (const c of linePrefixChanges(doc, next).reverse()) applied = applied.slice(0, c.from) + c.insert + applied.slice(c.to);
  expect(applied).toBe(next);
  if (from !== to) return next;
  const caret = shiftedCaret(doc, next, from);
  return `${next.slice(0, caret)}|${next.slice(caret)}`;
}
const indent = (doc: string) => shift(doc, 1);
const outdent = (doc: string) => shift(doc, -1);

describe("indenting list items", () => {
  it("nests a bullet under the one above, keeping the caret in its text", () => {
    expect(indent("- a\n- b|c")).toBe("- a\n  - b|c");
    expect(indent("- a\n- |")).toBe("- a\n  - |");
    expect(indent("- a\n|- b")).toBe("- a\n  |- b");
  });

  it("goes one level at a time and stops below the item above", () => {
    expect(indent("- a\n  - b\n- c|")).toBe("- a\n  - b\n  - c|");
    expect(indent("- a\n  - b\n  - c|")).toBe("- a\n  - b\n    - c|");
    expect(indent("- a\n  - b\n    - c|")).toBe("- a\n  - b\n    - c|");
    expect(indent("- a|\n- b")).toBe("- a|\n- b");
  });

  it("brings nested items and continuation lines along", () => {
    expect(indent("- a\n- b|\n  more\n  - c\n- d")).toBe("- a\n  - b|\n    more\n    - c\n- d");
    expect(indent("- a\n- b\n  mo|re")).toBe("- a\n  - b\n    mo|re");
  });

  it("uses the parent's text column and renumbers numbered lists", () => {
    expect(indent("1. a\n2. b|\n3. c")).toBe("1. a\n   1. b|\n2. c");
    expect(indent("1. a\n   1. b\n2. c|")).toBe("1. a\n   1. b\n   2. c|");
    expect(indent("9. a\n10. b\n11. c|")).toBe("9. a\n10. b\n    1. c|");
    expect(indent("1. a\n1. b|\n1. c")).toBe("1. a\n   1. b|\n1. c");
    expect(indent("- a\n1. b|\n2. c")).toBe("- a\n  1. b|\n1. c");
  });

  it("lines up with existing children, tabs included", () => {
    expect(indent("- a\n    - b\n- c|")).toBe("- a\n    - b\n    - c|");
    expect(indent("- a\n\t- b\n- c|")).toBe("- a\n\t- b\n    - c|");
  });

  it("handles task items", () => {
    expect(indent("- [ ] a\n- [x] b|")).toBe("- [ ] a\n  - [x] b|");
  });

  it("moves every selected item, or none when the first can't move", () => {
    expect(indent("- a\n- |b\n- c|\n- d")).toBe("- a\n  - b\n  - c\n- d");
    expect(indent("- a\n|- b\n|- c")).toBe("- a\n  - b\n- c");
    expect(indent("|- a\n- b|")).toBe("- a\n- b");
  });
});

describe("outdenting list items", () => {
  it("undoes an indent", () => {
    expect(outdent("- a\n  - b|")).toBe("- a\n- b|");
    expect(outdent("- a\n  - |")).toBe("- a\n- |");
    expect(outdent("1. a\n   1. b|\n2. c")).toBe("1. a\n2. b|\n3. c");
    expect(outdent("- a|")).toBe("- a|");
  });

  it("keeps the items below nested, now under the outdented one", () => {
    expect(outdent("- a\n  - b|\n  - c\n- d")).toBe("- a\n- b|\n  - c\n- d");
    expect(outdent("1. a\n   1. b|\n   2. c\n   3. d")).toBe("1. a\n2. b|\n   1. c\n   2. d");
    expect(outdent("9. a\n   - b|\n     - x\n   - c\n10. d")).toBe("9. a\n10. b|\n    - x\n    - c\n11. d");
  });

  it("takes the marker of the list it joins", () => {
    expect(outdent("1. a\n   - b|\n2. c")).toBe("1. a\n2. b|\n3. c");
  });

  it("moves every selected item", () => {
    expect(outdent("- a\n  - |b\n  - c|")).toBe("- a\n- b\n- c");
  });
});

describe("outside a list", () => {
  it("reports null so Tab keeps its native behavior", () => {
    expect(indent("te|xt")).toBeNull();
    expect(indent("# head|")).toBeNull();
    expect(indent("```\n- a\n- b|\n```")).toBeNull();
    expect(indent("- a\n  ```\n  co|de\n  ```")).toBeNull();
    expect(indent("> - a\n> - b|")).toBeNull();
  });
});
