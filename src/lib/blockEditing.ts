// Pure rules that make the block list behave like one document: what Enter,
// Backspace and Delete may do at a block boundary.
import { isTableMarkdown } from "./table";

const HR = /^(-{3,}|\*{3,}|_{3,})$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+\.)\s/;
const QUOTE = /^\s*>/;
const HEADING_MARKER = /^#{1,6}\s+/;
const BARE_HEADING_MARKER = /^#{1,6}\s+$/;
// The empty fenced scaffolds the insert menu produces.
const EMPTY_FENCE = /^(```[^\n]*|\$\$)\n\n(```|\$\$)$/;

/** Blocks whose syntax breaks if other text is glued onto them: fenced code
 * (including mermaid/bibtex), display math, tables and horizontal rules. */
export function isAtomicBlock(block: string): boolean {
  const text = block.trim();
  return text.startsWith("```") || text.startsWith("$$") || HR.test(text) || isTableMarkdown(text);
}

/** True when the caret (given the text before it) is inside an unclosed ```
 * code fence or $$ math fence, where Enter and paste must not split. */
export function isInsideOpenFence(before: string): boolean {
  let code = false;
  let math = false;
  for (const line of before.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      if (!math) code = !code;
    } else if (trimmed === "$$" && !code) {
      math = !math;
    }
  }
  return code || math;
}

/** Joins two adjacent blocks the way Backspace/Delete joins paragraphs.
 * `caret` is where the seam ends up. Null means the two can't be joined
 * without breaking one of them, so only the caret should move. */
export function mergeBlockText(previous: string, next: string): { text: string; caret: number } | null {
  if (next.trim() === "") return { text: previous, caret: previous.length };
  if (previous.trim() === "") return { text: next, caret: 0 };
  if (isAtomicBlock(previous) || isAtomicBlock(next)) return null;
  const lastLine = previous.slice(previous.lastIndexOf("\n") + 1);
  if ((LIST_ITEM.test(lastLine) && LIST_ITEM.test(next)) || (QUOTE.test(lastLine) && QUOTE.test(next))) {
    return { text: `${previous}\n${next}`, caret: previous.length + 1 };
  }
  return { text: previous + next.replace(HEADING_MARKER, ""), caret: previous.length };
}

/** Splits a block for Enter. Enter right after a heading's (hidden) marker
 * opens an empty line above instead of stripping the heading of its level. */
export function splitBlockText(block: string, cursor: number): { before: string; after: string; caret: number } {
  const before = block.slice(0, cursor);
  const after = block.slice(cursor);
  if (BARE_HEADING_MARKER.test(before) && after.trim() !== "") {
    return { before: "", after: block, caret: cursor };
  }
  return { before, after, caret: 0 };
}

/** Where typing should start in a newly inserted block: the blank middle line
 * of an empty fence, otherwise the end. */
export function scaffoldCaret(scaffold: string): number {
  return EMPTY_FENCE.test(scaffold) ? scaffold.indexOf("\n") + 1 : scaffold.length;
}

/** True when a collapsed caret at `head` has no visible text to its left, so
 * ArrowLeft should leave the block. Heading markers are hidden while editing. */
export function isAtBlockStart(block: string, head: number): boolean {
  return head === 0 || BARE_HEADING_MARKER.test(block.slice(0, head));
}
