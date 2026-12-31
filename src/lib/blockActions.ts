import { mergeBlockText, scaffoldCaret, splitBlockText } from "./blockEditing";
import { shiftedCaret, shiftListItems } from "./listIndent";
import { filterBlocks, inferOrigins, pickBlocks, recordOrigins, spliceBlocks, type BlockOrigins } from "./blockDiff";
import { insertPasteAtCursor, joinBlocks, splitBlocks, type PastePayload } from "./blocks";

// Cross-block caret hand-off: whenever an action activates a *different*
// block instance than the one the triggering event fired on (paste reflow,
// Enter-split, Backspace-merge), that new instance can't be positioned
// inline — the action records the target (block index + offset) here and
// LivePreviewEditor consumes it once as it activates (see LivePreviewEditor.tsx).
// Vertical arrow moves also pass the caret's screen `x`, so the editor can land
// under the same spot on the target's first or last visual line.
export const pendingBlockCaret: {
  target: { index: number; caret: number; x?: number; edge?: "first" | "last" } | null;
} = { target: null };

// Builds the handlers the block editor needs (edit/activate/jump), closed
// over the current block state. Plain closures rather than a hook — nothing
// here holds its own React state.
//
// Focus hand-off between blocks (split/merge/insert) needs no stray-blur
// bookkeeping: LivePreviewEditor ignores the native blur it emits while being
// unmounted, so `deactivateBlock` only ever runs for a genuine click-away.
export function createBlockActions(state: {
  content: string;
  blocksSnapshot: string[];
  activeBlockIndex: number | null;
  setBlocksSnapshot: (b: string[]) => void;
  setContent: (c: string) => void;
  setActiveBlockIndex: (i: number | null) => void;
  /** Whether someone else has the block at this index open. */
  isPeerEditing?: (index: number) => boolean;
  hasLivePeers?: () => boolean;
}) {
  const { blocksSnapshot, setBlocksSnapshot, setContent, setActiveBlockIndex } = state;

  function updateBlock(index: number, value: string) {
    const next = blocksSnapshot.slice();
    next[index] = value;
    setBlocksSnapshot(next);
    setContent(joinBlocks(next));
  }

  // `skipPrune` is set when focus is moving straight to another block: the
  // click that lands next already carries a block index captured from the
  // *current* (pre-prune) render, so renumbering the blocks here would point
  // it at the wrong block — or, if the clicked block is itself the empty one
  // being pruned, at no block at all. The prune is only cleanup, so it can
  // safely wait for a deactivation that isn't handing focus to a sibling.
  function deactivateBlock(options?: { skipPrune?: boolean }) {
    setActiveBlockIndex(null);
    if (options?.skipPrune) return;
    // Re-derive block boundaries from the current blocksSnapshot (merges/
    // creates blocks based on blank lines typed while editing) and drop
    // stray empty blocks so the note doesn't accumulate clutter. Rebuilt
    // from blocksSnapshot rather than `content` so a remote collab update
    // that only touched blocksSnapshot isn't undone by this blur — see
    // applyDocToLocalState in useCollab.ts, which now keeps both in sync,
    // but this avoids relying on that invariant holding everywhere.
    // A block a peer has open stays as it is, even an empty one: removing it
    // would close their editor. Only the runs between such blocks are tidied.
    // Awareness can lag behind a peer opening or switching blocks. Check the
    // connection at blur time and keep every blank block until we're alone.
    const keepEmpty = state.hasLivePeers?.();
    const fresh: string[] = [];
    const from: BlockOrigins = [];
    let start = 0;
    const tidyUntil = (end: number) => {
      const run = blocksSnapshot.slice(start, end);
      const tidied = splitBlocks(joinBlocks(run)).filter((b) => b.trim() !== "");
      // The first piece of each block continues it. (Pieces differ from `tidied`
      // when an unclosed fence swallowed the blocks below it.)
      let origins: BlockOrigins = [];
      const pieces = run.flatMap((block, index) => {
        const parts = splitBlocks(block).filter((b) => b.trim() !== "");
        parts.forEach((_, part) => origins.push(part === 0 ? index : null));
        return parts;
      });
      if (pieces.length !== tidied.length || pieces.some((piece, i) => piece !== tidied[i])) {
        origins = inferOrigins(run, tidied);
      }
      const offset = start;
      fresh.push(...tidied);
      from.push(...origins.map((index) => (index === null ? null : offset + index)));
    };
    blocksSnapshot.forEach((block, index) => {
      const preserve = (keepEmpty && block.trim() === "") || state.isPeerEditing?.(index);
      if (!preserve) return;
      tidyUntil(index);
      fresh.push(block);
      from.push(index);
      start = index + 1;
    });
    tidyUntil(blocksSnapshot.length);
    recordOrigins(fresh, blocksSnapshot, from);
    setBlocksSnapshot(fresh.length ? fresh : [""]);
  }

  function addBlockAtEnd() {
    const next = spliceBlocks(blocksSnapshot, blocksSnapshot.length, 0, "");
    setBlocksSnapshot(next);
    setActiveBlockIndex(next.length - 1);
  }

  // Splits the block at `index` into two at the cursor position, and
  // activates the new (second) block — Enter-to-continue.
  //
  // With a `paste` payload it instead performs a multi-block paste reflow: the
  // pasted text is segmented (blank-line paragraphs / fenced code) and spliced
  // across the model via insertPasteAtCursor, focusing the block that holds the
  // end of the paste. Routed through this same action (rather than a new prop)
  // because a paste is a generalized split-and-insert. Only called for pastes
  // that actually span multiple blocks — single-block/raw pastes are applied
  // inline inside LivePreviewEditor.
  function splitBlockAtCursor(index: number, cursor: number, paste?: PastePayload) {
    if (paste) {
      const result = insertPasteAtCursor(blocksSnapshot, index, cursor, paste.caretEnd, paste.text, {
        splitIntoBlocks: paste.splitIntoBlocks,
      });
      setBlocksSnapshot(result.blocks);
      setContent(joinBlocks(result.blocks));
      // Hand the caret offset to the block that's about to activate.
      pendingBlockCaret.target = { index: result.activeIndex, caret: result.caret };
      setActiveBlockIndex(result.activeIndex);
      return;
    }
    const { before, after, caret } = splitBlockText(blocksSnapshot[index], cursor);
    const next = spliceBlocks(blocksSnapshot, index, 1, before, after);
    setBlocksSnapshot(next);
    setContent(joinBlocks(next));
    // The new block is "after" — the text past the split point — so the
    // caret belongs at its very start, right where Enter was pressed.
    pendingBlockCaret.target = { index: index + 1, caret };
    setActiveBlockIndex(index + 1);
  }

  // Backspace at the very start of a block merges it into the end of the
  // previous block. No-op for the first block.
  function mergeIntoPrevious(index: number) {
    if (index === 0) return;
    const prev = blocksSnapshot[index - 1];
    const merged = mergeBlockText(prev, blocksSnapshot[index]);
    if (merged) {
      const next = spliceBlocks(blocksSnapshot, index - 1, 2, merged.text);
      setBlocksSnapshot(next);
      setContent(joinBlocks(next));
    }
    // The merge boundary — end of what used to be `prev` — is where the
    // caret was sitting when Backspace triggered the merge. A code block or
    // table is left intact and only receives the caret.
    pendingBlockCaret.target = { index: index - 1, caret: merged ? merged.caret : prev.length };
    setActiveBlockIndex(index - 1);
  }

  // Delete at the very end of a block pulls the next block up into it.
  function mergeNext(index: number) {
    if (index >= blocksSnapshot.length - 1) return;
    const merged = mergeBlockText(blocksSnapshot[index], blocksSnapshot[index + 1]);
    if (!merged) {
      pendingBlockCaret.target = { index: index + 1, caret: 0 };
      setActiveBlockIndex(index + 1);
      return;
    }
    const next = spliceBlocks(blocksSnapshot, index, 2, merged.text);
    setBlocksSnapshot(next);
    setContent(joinBlocks(next));
    // An empty block deleted from its end disappears and the next one takes
    // over its index, which needs a caret like any other hand-off.
    pendingBlockCaret.target = { index, caret: merged.caret };
    setActiveBlockIndex(index);
  }

  // Tab on a list item that opens its block, when the block above is a list too
  // (a blank line between items, or items added from the "+" menu): nesting
  // only exists within one block, so join the two. No-op after anything else.
  function indentIntoPrevious(index: number, caret: number) {
    if (index === 0) return;
    const joined = `${blocksSnapshot[index - 1]}\n${blocksSnapshot[index]}`;
    const at = blocksSnapshot[index - 1].length + 1 + caret;
    const text = shiftListItems(joined, at, at, 1);
    if (text === null || text === joined) return;
    const next = spliceBlocks(blocksSnapshot, index - 1, 2, text);
    setBlocksSnapshot(next);
    setContent(joinBlocks(next));
    pendingBlockCaret.target = { index: index - 1, caret: shiftedCaret(joined, text, at) };
    setActiveBlockIndex(index - 1);
  }

  // Arrow-up/down that has run out of lines inside the current block steps
  // into the adjacent one. Each block is its own editor, so without this the
  // caret just stops dead at every block boundary and vertical navigation
  // looks broken. Enters on the line nearest the edge it came from — the top
  // line when moving down, the bottom line when moving up — holding `column`
  // as far as that line's length allows, so the caret tracks roughly straight
  // down/up the page the way it would in one continuous document.
  //
  // `x` is the caret's screen position for vertical moves; it refines the
  // column once the target is laid out (wrapped lines, proportional glyphs).
  // ArrowLeft/Right pass an infinite or zero column to hit the near end.
  //
  // Returns false at the first/last block so the caller can fall back to
  // CodeMirror's own "move to start/end of doc" handling.
  function focusAdjacentBlock(index: number, direction: 1 | -1, column: number, x?: number): boolean {
    const target = index + direction;
    if (target < 0 || target >= blocksSnapshot.length) return false;
    const lines = blocksSnapshot[target].split("\n");
    const lineIndex = direction === 1 ? 0 : lines.length - 1;
    let caret = 0;
    for (let i = 0; i < lineIndex; i++) caret += lines[i].length + 1;
    caret += Math.min(column, lines[lineIndex].length);
    pendingBlockCaret.target = x === undefined
      ? { index: target, caret }
      : { index: target, caret, x, edge: direction === 1 ? "first" : "last" };
    setActiveBlockIndex(target);
    return true;
  }

  // Inserts one or more new blocks right after `index`, in order. `focus`
  // opens the first inserted block for text editing immediately; pass false
  // for blocks that render their own UI in view mode (table, mermaid, hr,
  // dropped files) so they show that UI right away instead of raw markdown.
  function insertBlocksAfter(index: number, scaffolds: string[], focus: boolean, fillEmpty = true) {
    if (scaffolds.length === 0) return;
    // Inserting from an empty line fills that line instead of leaving it behind.
    // One a peer has open is theirs to type in.
    const replace = fillEmpty && blocksSnapshot[index]?.trim() === "" && !state.isPeerEditing?.(index);
    const at = replace ? index : index + 1;
    const next = spliceBlocks(blocksSnapshot, at, replace ? 1 : 0, ...scaffolds);
    setBlocksSnapshot(next);
    setContent(joinBlocks(next));
    if (focus) pendingBlockCaret.target = { index: at, caret: scaffoldCaret(scaffolds[0]) };
    setActiveBlockIndex(focus ? at : null);
  }

  function insertBlockAfter(index: number, scaffold: string, focus = true) {
    insertBlocksAfter(index, [scaffold], focus);
  }

  // Removes the given block indices (used by block-selection delete/cut).
  function removeBlocks(indices: number[]) {
    const toRemove = new Set(indices);
    const next = filterBlocks(blocksSnapshot, (i) => !toRemove.has(i));
    const fresh = next.length ? next : [""];
    setBlocksSnapshot(fresh);
    setContent(joinBlocks(fresh));
  }

  // Moves the block at `from` to sit at position `to` (drag-and-drop
  // reordering). `to` is expressed in terms of the array *before* the move —
  // i.e. "insert before the block currently at index `to`" — so when moving
  // a block forward we need to shift the target down by one to account for
  // the removal that happens first.
  function reorderBlock(from: number, to: number) {
    if (from === to) return;
    const order = blocksSnapshot.map((_, index) => index);
    const insertAt = from < to ? to - 1 : to;
    order.splice(insertAt, 0, ...order.splice(from, 1));
    const next = pickBlocks(blocksSnapshot, order);
    setBlocksSnapshot(next);
    setContent(joinBlocks(next));
    const active = state.activeBlockIndex;
    if (active !== null) {
      if (active === from) {
        setActiveBlockIndex(insertAt);
      } else {
        let mapped = active;
        if (from < active && insertAt >= active) mapped -= 1;
        else if (from > active && insertAt <= active) mapped += 1;
        if (mapped !== active) setActiveBlockIndex(mapped);
      }
    }
  }

  function jumpToOffset(offset: number) {
    // Find which block that offset falls into and activate it for editing.
    let consumed = 0;
    for (let i = 0; i < blocksSnapshot.length; i++) {
      const len = blocksSnapshot[i].length;
      if (offset <= consumed + len || i === blocksSnapshot.length - 1) {
        // Caret at the end of the target line; the editor scrolls it into view.
        const lineEnd = blocksSnapshot[i].indexOf("\n", Math.max(0, offset - consumed));
        pendingBlockCaret.target = { index: i, caret: lineEnd < 0 ? len : lineEnd };
        setActiveBlockIndex(i);
        return;
      }
      consumed += len + 2; // account for the "\n\n" separator
    }
  }

  return {
    updateBlock,
    deactivateBlock,
    addBlockAtEnd,
    splitBlockAtCursor,
    mergeIntoPrevious,
    mergeNext,
    indentIntoPrevious,
    focusAdjacentBlock,
    insertBlockAfter,
    insertBlocksAfter,
    removeBlocks,
    reorderBlock,
    jumpToOffset,
  };
}
