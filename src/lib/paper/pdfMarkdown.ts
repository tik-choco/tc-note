import type { TextItem } from "pdfjs-dist/types/src/display/api";
import { marked } from "marked";

export type PdfTextItem = Pick<TextItem, "str" | "hasEOL" | "height" | "width" | "transform">;

interface Line {
  text: string;
  size: number;
  x: number;
  y: number;
  rotated: boolean;
}

function textLines(items: readonly PdfTextItem[]): Line[] {
  const lines: Line[] = [];
  let line: Line | undefined;
  let right = 0;
  for (const { str, hasEOL, width, height, transform: [a, b, c, d, x, y] } of items) {
    if (str.trim()) {
      const size = Math.hypot(c, d) || height || 1;
      const rotated = Math.abs(b) > Math.abs(a);
      if (!line || (!rotated && Math.abs(y - line.y) > Math.min(size, line.size) * 0.6)) {
        line = { text: str, size, x, y, rotated };
        lines.push(line);
      } else {
        const gap = x - right > size * 0.12 && !/\s$/.test(line.text) && !/^\s/.test(str);
        line.text += (gap ? " " : "") + str;
      }
      right = x + width;
    } else if (line) {
      line.text += str;
    }
    if (hasEOL) line = undefined;
  }
  return lines;
}

function appendLine(paragraph: string, line: string): string {
  if (/[\p{L}\p{M}][-\u00ad\u2010]$/u.test(paragraph) && /^[\p{Ll}\p{M}]/u.test(line)) {
    return paragraph.slice(0, -1) + line;
  }
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
  const space = cjk.test(paragraph.slice(-1)) && cjk.test(line[0]) ? "" : " ";
  return paragraph + space + line;
}

export function pdfPageToMarkdown(items: readonly PdfTextItem[]): string {
  const lines = textLines(items);
  const sizes = new Map<number, number>();
  for (const { size, text } of lines) {
    const rounded = Math.round(size * 2) / 2;
    sizes.set(rounded, (sizes.get(rounded) ?? 0) + text.trim().length);
  }
  const body = [...sizes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 1;
  const headingSizes = [...sizes.keys()].filter(size => size >= body * 1.18).sort((a, b) => b - a);

  const blocks: string[] = [];
  let paragraph = "";
  let previous: Line | undefined;
  const flush = () => {
    if (paragraph) blocks.push(paragraph);
    paragraph = "";
  };
  for (const line of lines) {
    const text = line.text.trim();
    const heading = headingSizes.indexOf(Math.round(line.size * 2) / 2);
    if (heading >= 0) {
      flush();
      blocks.push("#".repeat(Math.min(6, heading + 1)) + " " + text);
    } else {
      if (previous && !previous.rotated && !line.rotated) {
        const delta = previous.y - line.y;
        const indent = line.x - previous.x;
        if (delta < 0 || delta > Math.max(previous.size, line.size) * 1.65 || indent > line.size) flush();
      }
      paragraph = paragraph ? appendLine(paragraph, text) : text;
    }
    previous = line;
  }
  flush();
  return blocks.join("\n\n");
}

export function validatePageMarkdown(value: unknown, original: string): string {
  if (typeof value !== "string") throw new Error("Invalid page Markdown");
  const text = value.trim().replace(/^\x60{3}(?:markdown|md)?[^\S\n]*\n([\s\S]*?)\n\x60{3}$/i, "$1").trim();
  if (!text || text.length > Math.max(4000, original.length * 4) || text.includes("\0")) {
    throw new Error("Invalid page Markdown");
  }
  marked.walkTokens(marked.lexer(text), token => {
    if (token.type === "html" || token.type === "image" ||
        (token.type === "link" && !original.includes(token.href))) {
      throw new Error("Unexpected markup in page Markdown");
    }
  });
  return text;
}
