import { describe, expect, it } from "vitest";
import { findQuotePage, findQuoteSpan, normalizeQuote } from "../quoteSearch";

describe("PDF quote search", () => {
  it("normalizes full-width text, half-width kana, ligatures, and layout whitespace", () => {
    expect(normalizeQuote("ＡＢ\u3000 ｶﾞ fi\tﬁ\u200b\n")).toBe("ABガfifi");
    expect(normalizeQuote("re\u00adsearch")).toBe("research");
    expect(normalizeQuote("Inter‐ \r\n national")).toBe("International");
    expect(normalizeQuote("a well-known result")).toBe("awell-knownresult");
  });

  it("prefers the cited page and falls back to the earliest known page in PDF order", () => {
    const pages = new Map([[4, "この研究"], [2, "この　研 究"], [1, "要旨"]]);
    expect(findQuotePage(pages, "この研究", 4)).toBe(4);
    expect(findQuotePage(pages, "この研究", 1)).toBe(2);
    expect(findQuotePage(pages, "この研究", 6)).toBe(2);
    expect(findQuotePage(pages, "この研究", null)).toBe(2);
    expect(findQuotePage(pages, "新しい手法", 3)).toBeNull();
    expect(findQuotePage(pages, "\n　", 2)).toBeNull();
    expect(findQuotePage(new Map(), "この研究", 4)).toBeNull();
  });

  it("maps the search to original UTF-16 offsets for the PDF text highlight", () => {
    const before = "😀\t前文　";
    const match = "Ａﬃliated inter-\r\n national";
    const text = before + match + " study";
    expect(findQuoteSpan(text, "Affiliated international")).toEqual({
      start: before.length,
      end: before.length + match.length,
    });
    expect(findQuoteSpan("a ｶﾞ b", "ガ")).toEqual({ start: 2, end: 4 });
    expect(findQuoteSpan("x Ａ", "b")).toBeNull();
  });

  it("also matches compound words with the line-end hyphen retained", () => {
    const match = "state-of-the-\nart";
    const text = "x " + match + " y";
    expect(findQuotePage(new Map([[1, text]]), "state-of-the-art", 1)).toBe(1);
    expect(findQuoteSpan(text, "state-of-the-art")).toEqual({ start: 2, end: 2 + match.length });
    expect(findQuoteSpan(text, "-art")).toEqual({ start: text.lastIndexOf("-"), end: text.indexOf(" y") });
  });
});
