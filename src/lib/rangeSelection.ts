// Text selections that span several rendered blocks: reading them from the DOM
// and applying copy/delete/paste to the markdown blocks underneath.
import { isAtomicBlock, mergeBlockText } from "./blockEditing";
import { insertPasteAtCursor, joinBlocks } from "./blocks";
import { sourceOffsetFromRendered } from "./clickOffset";

export interface BlockPoint {
  index: number;
  offset: number;
}

export interface BlockRange {
  start: BlockPoint;
  end: BlockPoint;
}

export interface RangeEdit {
  blocks: string[];
  /** The block and offset where the caret belongs afterwards. */
  activeIndex: number;
  caret: number;
}

export function rangeText(blocks: string[], { start, end }: BlockRange): string {
  if (start.index === end.index) return blocks[start.index].slice(start.offset, end.offset);
  return joinBlocks([
    blocks[start.index].slice(start.offset),
    ...blocks.slice(start.index + 1, end.index),
    blocks[end.index].slice(0, end.offset),
  ].filter((part) => part !== ""));
}

/** Removes the selected text, joining what is left on either side, and
 * optionally pastes `insert` in its place. */
export function replaceRange(blocks: string[], { start, end }: BlockRange, insert = ""): RangeEdit {
  const head = blocks[start.index].slice(0, start.offset);
  const tail = blocks[end.index].slice(end.offset);
  const merged = mergeBlockText(head, tail);
  const joined = merged ? [merged.text] : [head, tail];
  const caret = merged ? merged.caret : head.length;
  const next = blocks.slice();
  next.splice(start.index, end.index - start.index + 1, ...joined);
  if (!insert) return { blocks: next, activeIndex: start.index, caret };
  return insertPasteAtCursor(next, start.index, caret, caret, insert, { splitIntoBlocks: true });
}

/** Replaces whole selected blocks with pasted text (or nothing). */
export function replaceBlocks(blocks: string[], indices: number[], insert: string): RangeEdit {
  const selected = new Set(indices);
  const first = Math.min(...indices);
  const next = blocks.filter((_, i) => !selected.has(i));
  next.splice(first, 0, "");
  return insertPasteAtCursor(next, first, 0, 0, insert, { splitIntoBlocks: true });
}

/** Undo for a range edit. Restores `before` exactly while the note is still as
 * the edit left it; after further typing it only re-inserts the removed blocks,
 * so nothing typed since is lost. */
export function undoRangeEdit(
  current: string[],
  before: string[],
  after: string[],
  range: { from: number; to: number },
): string[] {
  // Leaving the editor drops empty blocks, which is not a change worth keeping.
  const written = (blocks: string[]) => joinBlocks(blocks.filter((block) => block.trim() !== ""));
  if (written(current) === written(after)) return before;
  const next = current.slice();
  next.splice(Math.min(range.from, next.length), 0, ...before.slice(range.from, range.to + 1));
  return next;
}

/** The current native selection as block offsets, or null unless it starts and
 * ends in two different blocks of `editor`. */
export function readCrossBlockSelection(editor: HTMLElement, blocks: string[]): BlockRange | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return null;
  const rows = Array.from(editor.querySelectorAll<HTMLElement>(".block-row[data-index]"))
    .filter((row) => range.intersectsNode(row));
  const rendered = (row: HTMLElement) => row.querySelector<HTMLElement>(".block-rendered");
  // Drop an outermost row the selection only brushed (its gutter or padding).
  while (rows.length) {
    const content = rendered(rows[0]);
    if (!content || content.contains(range.startContainer) || range.comparePoint(content, 0) !== -1) break;
    rows.shift();
  }
  while (rows.length) {
    const content = rendered(rows[rows.length - 1]);
    if (!content || content.contains(range.endContainer) || range.comparePoint(content, content.childNodes.length) !== 1) break;
    rows.pop();
  }
  if (rows.length < 2) return null;

  const point = (row: HTMLElement, side: "start" | "end"): BlockPoint | null => {
    const index = Number(row.dataset.index);
    const source = blocks[index];
    if (source === undefined) return null;
    const whole = side === "start" ? 0 : source.length;
    const content = rendered(row);
    const node = side === "start" ? range.startContainer : range.endContainer;
    // Fences, tables and rules are only ever taken whole.
    if (!content || isAtomicBlock(source) || !content.contains(node)) return { index, offset: whole };
    const before = document.createRange();
    before.selectNodeContents(content);
    before.setEnd(node, side === "start" ? range.startOffset : range.endOffset);
    const prefix = before.toString();
    if (prefix.trim() === "") return { index, offset: 0 };
    return { index, offset: sourceOffsetFromRendered(source, prefix, content.textContent ?? "") };
  };

  const start = point(rows[0], "start");
  const end = point(rows[rows.length - 1], "end");
  return start && end ? { start, end } : null;
}
