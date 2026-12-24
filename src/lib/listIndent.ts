// Tab / Shift+Tab on list items. Works on the markdown source, using the parsed
// structure to pick an indentation that really nests: a child has to start at
// its parent's text column, which is 2 for "- " but 3 for "1. ".
import { markdownLanguage } from "@codemirror/lang-markdown";

type Tree = ReturnType<typeof markdownLanguage.parser.parse>;
type Node = Tree["topNode"];

interface Item {
  node: Node;
  /** First and last line (0-based), nested items included. */
  line: number;
  end: number;
  /** Column of the marker, and of the text after it. */
  column: number;
  content: number;
  marker: string;
}

const TAB_SIZE = 4;
const isList = (node: Node | null): node is Node => node?.name === "BulletList" || node?.name === "OrderedList";

function indentOf(line: string): { length: number; column: number } {
  let column = 0;
  let length = 0;
  for (; line[length] === " " || line[length] === "\t"; length += 1) {
    column += line[length] === "\t" ? TAB_SIZE - (column % TAB_SIZE) : 1;
  }
  return { length, column };
}

function lineIndex(doc: string, offset: number): number {
  return doc.slice(0, offset).split("\n").length - 1;
}

// Null for an item whose marker is not the first thing on its line (inside a
// quote, or "- - a"); those keep their source layout.
function readItem(doc: string, node: Node): Item | null {
  const mark = node.getChild("ListMark");
  if (!mark) return null;
  const line = lineIndex(doc, node.from);
  const text = doc.split("\n")[line];
  const { length, column } = indentOf(text);
  if (doc.lastIndexOf("\n", mark.from - 1) + 1 + length !== mark.from) return null;
  const marker = doc.slice(mark.from, mark.to);
  const rest = text.slice(length + marker.length);
  const gap = /^ {1,4}(?=\S)/.exec(rest)?.[0].length ?? 1;
  return { node, line, end: lineIndex(doc, node.to), column, content: column + marker.length + gap, marker };
}

/** The innermost list item covering a line, or null (also inside its code). */
function itemAt(doc: string, line: number): Item | null {
  let found: Node | null = null;
  markdownLanguage.parser.parse(doc).iterate({
    enter: (ref) => {
      if (ref.name !== "ListItem" && ref.name !== "FencedCode") return;
      if (lineIndex(doc, ref.from) > line || lineIndex(doc, ref.to) < line) return;
      // The line that opens a fence right after a marker is still the item's.
      if (ref.name === "ListItem") found = ref.node;
      else if (!found || lineIndex(doc, found.from) !== line) found = null;
    },
  });
  return found && readItem(doc, found);
}

function numberOf(marker: string): number | null {
  const value = Number.parseInt(marker, 10);
  return Number.isNaN(value) ? null : value;
}

function addToNumber(marker: string, delta: number): string {
  const value = numberOf(marker);
  return value === null ? marker : `${value + delta}${marker.slice(-1)}`;
}

// A numbered list only starts reliably at 1: any other number right below a
// line of text is read as more of that text.
const firstMarker = (marker: string) => (numberOf(marker) === null ? marker : `1${marker.slice(-1)}`);

// Moves an item to a column with a marker; everything inside it follows its text.
function placeItem(lines: string[], item: Item, column: number, marker: string): void {
  const text = lines[item.line];
  lines[item.line] = " ".repeat(column) + marker + text.slice(indentOf(text).length + item.marker.length);
  const delta = column + marker.length - (item.column + item.marker.length);
  if (delta === 0) return;
  for (let i = item.line + 1; i <= item.end; i += 1) {
    const indent = indentOf(lines[i]);
    if (indent.length === lines[i].length) continue;
    lines[i] = " ".repeat(Math.max(0, indent.column + delta)) + lines[i].slice(indent.length);
  }
}

function itemsAfter(doc: string, node: Node): Item[] {
  const items: Item[] = [];
  for (let next = node.nextSibling; next; next = next.nextSibling) {
    const item = next.name === "ListItem" ? readItem(doc, next) : null;
    if (item) items.push(item);
  }
  return items;
}

// Shifts the numbers that count on from `item`. A list numbered some other way
// ("1. 1. 1.") is left as written.
function renumberAfter(doc: string, lines: string[], item: Item, delta: number): void {
  let expected = numberOf(item.marker);
  if (expected === null) return;
  for (const next of itemsAfter(doc, item.node)) {
    expected += 1;
    if (numberOf(next.marker) !== expected) return;
    placeItem(lines, next, next.column, addToNumber(next.marker, delta));
  }
}

function lastItem(doc: string, list: Node | null): Item | null {
  return isList(list) && list.lastChild ? readItem(doc, list.lastChild) : null;
}

// Makes the item the last child of the item above it at the same level.
function indentItem(doc: string, line: number): string | null {
  const item = itemAt(doc, line);
  if (!item) return null;
  const previousNode = item.node.prevSibling;
  const previous = previousNode ? readItem(doc, previousNode) : lastItem(doc, item.node.parent?.prevSibling ?? null);
  if (!previous) return null;
  const lines = doc.split("\n");
  const sibling = lastItem(doc, previous.node.lastChild);
  if (sibling) placeItem(lines, item, sibling.column, addToNumber(sibling.marker, 1));
  else placeItem(lines, item, previous.content, firstMarker(item.marker));
  renumberAfter(doc, lines, item, -1);
  return lines.join("\n");
}

// Makes the item the next sibling of its parent. Items that followed it stay
// where they are on screen, which makes them its children.
function outdentItem(doc: string, line: number): string | null {
  const item = itemAt(doc, line);
  const parentNode = item?.node.parent?.parent;
  const parent = parentNode?.name === "ListItem" ? readItem(doc, parentNode) : null;
  if (!item || !parent) return null;
  const lines = doc.split("\n");
  const marker = addToNumber(parent.marker, 1);
  placeItem(lines, item, parent.column, marker);

  const delta = parent.column + marker.length - (item.column + item.marker.length);
  const child = lastItem(doc, item.node.lastChild);
  const column = child ? child.column + delta : item.content + delta;
  let last = child?.marker ?? null;
  for (const next of itemsAfter(doc, item.node)) {
    last = last === null ? firstMarker(next.marker) : addToNumber(last, 1);
    placeItem(lines, next, column, last);
  }
  for (let list = item.node.parent?.nextSibling ?? null; isList(list); list = list.nextSibling) {
    const first = list.firstChild && readItem(doc, list.firstChild);
    if (!first) continue;
    for (const next of [first, ...itemsAfter(doc, first.node)]) placeItem(lines, next, column, next.marker);
  }
  renumberAfter(doc, lines, parent, 1);
  return lines.join("\n");
}

/** Indents (1) or outdents (-1) the list items touched by the selection, along
 * with everything nested in them. Returns the new text, unchanged when the
 * items can't go further, or null when the selection isn't on a list item.
 * The number of lines never changes. */
export function shiftListItems(doc: string, from: number, to: number, direction: 1 | -1): string | null {
  const first = lineIndex(doc, from);
  // A selection ending at the start of a line doesn't include that line.
  const last = Math.max(first, lineIndex(doc, to > from && doc[to - 1] === "\n" ? to - 1 : to));
  const targets: number[] = [];
  let covered = -1;
  for (let line = first; line <= last; line += 1) {
    if (line <= covered) continue;
    const item = itemAt(doc, line);
    if (!item) continue;
    targets.push(item.line);
    covered = item.end;
  }
  if (targets.length === 0) return null;

  let result = doc;
  for (const line of targets) {
    const next = direction === 1 ? indentItem(result, line) : outdentItem(result, line);
    // The rest must not end up nested under a first item that couldn't move.
    if (next === null && direction === 1) break;
    result = next ?? result;
  }
  return result;
}

/** Where a caret goes after shiftListItems: same line, same text to its right. */
export function shiftedCaret(before: string, after: string, caret: number): number {
  const line = lineIndex(before, caret);
  const lines = after.split("\n");
  const start = lines.slice(0, line).reduce((sum, text) => sum + text.length + 1, 0);
  const lineEnd = before.indexOf("\n", caret);
  const tail = (lineEnd < 0 ? before.length : lineEnd) - caret;
  return start + Math.max(0, lines[line].length - tail);
}

/** The edits turning `before` into `after`, limited to each line's prefix. */
export function linePrefixChanges(before: string, after: string): { from: number; to: number; insert: string }[] {
  const changes: { from: number; to: number; insert: string }[] = [];
  const next = after.split("\n");
  let offset = 0;
  before.split("\n").forEach((line, i) => {
    let old = line.length;
    let now = next[i].length;
    while (old > 0 && now > 0 && line[old - 1] === next[i][now - 1]) {
      old -= 1;
      now -= 1;
    }
    if (old > 0 || now > 0) changes.push({ from: offset, to: offset + old, insert: next[i].slice(0, now) });
    offset += line.length + 1;
  });
  return changes;
}
