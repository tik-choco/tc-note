import { describe, expect, it } from "vitest";
import { decodeTable, parseTable } from "../csv";

describe("table files", () => {
  it("decodes UTF-8 with or without BOM and Shift_JIS", () => {
    const japanese = "名前,年\n";
    expect(decodeTable(new TextEncoder().encode(japanese))).toBe(japanese);
    expect(decodeTable(new TextEncoder().encode("\uFEFF" + japanese))).toBe(japanese);
    expect(decodeTable(Uint8Array.of(0x96, 0xbc, 0x91, 0x4f, 44, 0x94, 0x4e, 10))).toBe(japanese);
  });

  it("parses quoted separators, escaped quotes, embedded newlines, and CRLF", () => {
    const text = 'name,comment,\r\n"Smith, J.","said ""hi""\r\nagain",\r\n';
    expect(parseTable(text, ",")).toEqual({
      count: 2, rows: [["name", "comment", ""], ["Smith, J.", 'said "hi"\r\nagain', ""]],
    });
  });

  it("uses tabs for TSV and handles the last cell without a line ending", () => {
    const text = '"header\twith tab"\tsecond\r\n"line\nnext"\tx,y';
    expect(parseTable(text, "\t").rows).toEqual([["header\twith tab", "second"], ["line\nnext", "x,y"]]);
    expect(parseTable("", ",")).toEqual({ rows: [], count: 0 });
    expect(parseTable('""\r', ",")).toEqual({ rows: [[""]], count: 1 });
  });

  it("counts all records while retaining only the requested rows", () => {
    const text = "a,b\n" + '"line\nwrap",c\n'.repeat(1002);
    const parsed = parseTable(text, ",", 1001);
    expect(parsed.count).toBe(1003);
    expect(parsed.rows).toHaveLength(1001);
    expect(parsed.rows.at(-1)).toEqual(["line\nwrap", "c"]);
  });
});
