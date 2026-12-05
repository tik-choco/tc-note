// Maps a position in a block's rendered text back to an offset in its markdown
// source, so a click (or a selection end) lands where the user pointed.

// How many unrelated visible characters a single rendered character may skip
// over before it is treated as having no source counterpart (KaTeX glyphs,
// entities). Keeps one odd character from dragging the caret far away.
const SEARCH_WINDOW = 40;

/** Marks the source characters that never appear in the rendered text. */
function hiddenMask(source: string): boolean[] {
  const hidden = new Array<boolean>(source.length).fill(false);
  const hide = (from: number, length: number) => hidden.fill(true, from, from + length);
  let start = 0;
  let inFence = false;
  for (const line of source.split("\n")) {
    if (line.trim().startsWith("```")) {
      hide(start, line.length);
      inFence = !inFence;
    } else if (!inFence) {
      if (/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line) && line.includes("-")) {
        hide(start, line.length);
      } else {
        const marker = /^\s*(?:>\s?)*\s*(?:#{1,6}\s+|(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s*)?)?/.exec(line);
        if (marker) hide(start, marker[0].length);
        // Images render no text at all; links and wiki links hide their target.
        for (const match of line.matchAll(/!\[[^\]]*\]\([^)]*\)|\]\([^)]*\)|\[\[[^\]|]+\|/g)) {
          hide(start + match.index, match[0].length);
        }
      }
    }
    start += line.length + 1;
  }
  return hidden;
}

/** `prefix` is the rendered text before the point; `total` is the block's whole
 * rendered text. */
export function sourceOffsetFromRendered(source: string, prefix: string, total?: string): number {
  if (total !== undefined && prefix.trim() !== "" && prefix.trimEnd() === total.trimEnd()) return source.length;
  const hidden = hiddenMask(source);
  const visible = (index: number) => !hidden[index] && !/\s/.test(source[index]);
  const nextVisible = (from: number) => {
    for (let i = from; i < source.length; i++) if (visible(i)) return i;
    return source.length;
  };
  if (prefix.trim() === "") return nextVisible(0);

  let position = 0;
  for (let p = 0; p < prefix.length; p++) {
    const char = prefix[p];
    if (/\s/.test(char)) continue;
    let skipped = 0;
    for (let i = position; i < source.length && skipped < SEARCH_WINDOW; i++) {
      if (hidden[i]) continue;
      if (source[i] === char) {
        position = i + 1;
        break;
      }
      if (visible(i)) skipped++;
    }
  }

  const trailing = /\s*$/.exec(prefix)![0];
  // A new rendered line: skip to the next line's first visible character.
  if (trailing.includes("\n")) return nextVisible(position);
  for (let i = 0; i < trailing.length && /[ \t]/.test(source[position] ?? ""); i++) position++;
  return position;
}
