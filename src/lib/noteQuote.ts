// Finds a quoted passage in the rendered note and selects it.

/** Characters that vary between a quote and its source without changing it. */
function fold(char: string): string {
  return char.normalize("NFKC").toLowerCase().replace(/[\s*_`~#>|]/g, "");
}

/** Offsets into `text` of the passage matching `quote`, ignoring spacing,
 * letter case, width and Markdown marks. */
export function findQuote(text: string, quote: string): { start: number; end: number } | null {
  const needle = fold(quote);
  if (!needle) return null;
  let hay = "";
  const offsets: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const folded = fold(text[i]);
    hay += folded;
    for (let n = 0; n < folded.length; n++) offsets.push(i);
  }
  const at = hay.indexOf(needle);
  return at < 0 ? null : { start: offsets[at], end: offsets[at + needle.length - 1] + 1 };
}

export function selectQuote(root: HTMLElement, quote: string): boolean {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, node =>
    node.parentElement?.closest(".block-rendered") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT);
  const nodes: { node: Text; from: number }[] = [];
  let text = "";
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    nodes.push({ node, from: text.length });
    text += node.data;
  }
  const found = findQuote(text, quote);
  if (!found) return false;
  const point = (offset: number) => nodes.findLast(({ from }) => from <= offset)!;
  const first = point(found.start);
  const last = point(found.end - 1);
  const range = document.createRange();
  range.setStart(first.node, found.start - first.from);
  range.setEnd(last.node, found.end - last.from);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  first.node.parentElement?.scrollIntoView({ block: "center" });
  return true;
}
