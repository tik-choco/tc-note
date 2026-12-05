import { describe, expect, it } from "vitest";
import { sourceOffsetFromRendered } from "../clickOffset";

describe("sourceOffsetFromRendered", () => {
  it("skips a heading marker", () => {
    expect(sourceOffsetFromRendered("# Title", "")).toBe(2);
    expect(sourceOffsetFromRendered("# Title", "Tit")).toBe(5);
  });

  it("lands inside the clicked list item, including right at its start", () => {
    const source = "- one\n- two";
    expect(sourceOffsetFromRendered(source, "\none\n")).toBe(8);
    expect(sourceOffsetFromRendered(source, "\none\nt")).toBe(9);
  });

  it("looks past emphasis markers and link targets", () => {
    expect(sourceOffsetFromRendered("a **bold** word", "a bo")).toBe(6);
    const link = "see [docs](https://example.com/and) and";
    expect(sourceOffsetFromRendered(link, "see docs a")).toBe(link.lastIndexOf("and") + 1);
  });

  it("goes to the very end, closing markers included, at the end of the text", () => {
    expect(sourceOffsetFromRendered("a **bold**", "a bold", "a bold\n")).toBe(10);
  });

  it("does not hide list-like lines inside a code fence", () => {
    expect(sourceOffsetFromRendered("```\n- x\n```", "- ")).toBe(6);
  });
});
