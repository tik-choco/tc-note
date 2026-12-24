import { Marked } from "marked";
import { describe, expect, it } from "vitest";
import { hasSetextHeading, restoreEmptyNestedBullet } from "../setextHeading";

const md = new Marked({ breaks: true });
md.use({ walkTokens: restoreEmptyNestedBullet });
const html = (text: string) => (md.parse(text, { async: false })).replace(/\n/g, "");

describe("hasSetextHeading", () => {
  it.each([
    "- a\n- b\n- ",
    "- a\n- b\n-",
    "- a\n- \n- b",
    "- a\n  - ",
    "- a\n  - b\n    - ",
    "1. a\n2. b\n- ",
    "> - a\n> - ",
    "# a\n- ",
    "```yaml\na: 1\n---\n```",
    "- a\n---",
  ])("is false for %j", (text) => expect(hasSetextHeading(md, text)).toBe(false));

  it.each(["a\n---", "a\n===", "a\nb\n---", "> a\n> ---", "- a\n  ---", "\\# a\n---"])(
    "is true for %j",
    (text) => expect(hasSetextHeading(md, text)).toBe(true),
  );
});

describe("restoreEmptyNestedBullet", () => {
  it("keeps the parent of an empty nested item as plain text", () => {
    expect(html("- **a**\n  - ")).toBe("<ul><li><strong>a</strong><ul><li></li></ul></li></ul>");
    expect(html("- a\n  - b\n    - ")).toBe("<ul><li>a<ul><li>b<ul><li></li></ul></li></ul></li></ul>");
  });

  it("joins the items that follow the empty one", () => {
    expect(html("- a\n  - \n  - b\n- c")).toBe("<ul><li>a<ul><li></li><li>b</li></ul></li><li>c</li></ul>");
  });

  it("leaves real headings alone", () => {
    expect(html("- a\n  ---")).toContain("<h2>a</h2>");
    expect(html("a\n---")).toBe("<h2>a</h2>");
  });
});
