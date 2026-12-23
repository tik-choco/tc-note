import { describe, expect, it } from "vitest";
import { pdfPageToMarkdown, validatePageMarkdown, type PdfTextItem } from "../pdfMarkdown";

function item(str: string, size: number, y: number, x = 24, hasEOL = true): PdfTextItem {
  return { str, height: size, width: size * str.length / 2, transform: [size, 0, 0, size, x, y], hasEOL };
}

describe("PDF Markdown", () => {
  it("creates headings from font size and paragraphs from baseline gaps", () => {
    const content = [
      item("Paper title", 24, 320),
      item("Abstract", 16, 280),
      item("We present an inter-", 10, 260),
      item("national experiment.", 10, 248),
      item("It has two conditions.", 10, 222),
    ];
    expect(pdfPageToMarkdown(content)).toBe("# Paper title\n\n## Abstract\n\nWe present an international experiment.\n\nIt has two conditions.");
  });

  it("uses geometry to join inline runs and find lines with no EOL marker", () => {
    expect(pdfPageToMarkdown([
      item("一つ", 12, 40, 24, false), item("目", 12, 40, 36, false), item("の文章。", 12, 26),
    ])).toBe("一つ目の文章。");
    expect(pdfPageToMarkdown([])).toBe("");
  });

  it("validates the AI response and unwraps a Markdown fence", () => {
    expect(validatePageMarkdown("```markdown\n# Heading\n```", "Heading")).toBe("# Heading");
    for (const value of [null, " ", "body\0text", "x".repeat(4001), "<img src=https://example.com/a>",
      "![figure][image]\n\n[image]: https://example.com/a", "[link](https://example.com)"]) {
      expect(() => validatePageMarkdown(value, "body text")).toThrow();
    }
    expect(validatePageMarkdown("https://example.com", "See https://example.com")).toBe("https://example.com");
  });
});
