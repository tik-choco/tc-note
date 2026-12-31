// Assigns stable ids to a plain string[] of blocks across edits, so the
// collab layer can store each block under its own Yjs map key instead of
// replacing the whole list on every keystroke (which would blow away
// concurrent edits to other blocks — see collab.ts) — and computes the
// minimal set of Yjs writes needed to move the doc from the old shape to
// the new one, so two peers making structural edits at the same time don't
// interleave into duplicated blocks either.
//
// Everything rests on one question: which old block, if any, is each new
// block? The text alone cannot always tell — of two empty blocks in a row,
// either may be the one just added — and a wrong guess hands the block a peer
// is typing in to someone else. So the actions that add, remove or move blocks
// record the answer (recordOrigins). It is inferred from the text only for
// lists that come without one, such as a restored version.

/** For each new block, the index of the old block it continues, or null when it is new. */
export type BlockOrigins = (number | null)[];

const recorded = new WeakMap<string[], { base: string[]; from: BlockOrigins }>();

/** Notes how `next` was made from `base`, and returns `next`. */
export function recordOrigins(next: string[], base: string[], from: BlockOrigins): string[] {
  recorded.set(next, { base, from });
  return next;
}

/** What was recorded between `base` and `next`, over any number of steps. */
export function originsSince(base: string[], next: string[]): BlockOrigins | undefined {
  let step = recorded.get(next);
  let from = step?.from;
  while (step && from && step.base !== base) {
    step = recorded.get(step.base);
    from = step && from.map((index) => (index === null ? null : step!.from[index]));
  }
  return from;
}

/** Drops the record once it is used, so that old lists are not kept alive. */
export function forgetOrigins(next: string[]): void {
  recorded.delete(next);
}

/** Array.splice on a copy of `blocks`. The other blocks keep their identity, and
 * so does a replaced block that is still there unchanged; when as many blocks
 * are put in as taken out, each continues the one in its place. */
export function spliceBlocks(blocks: string[], start: number, count: number, ...items: string[]): string[] {
  const at = Math.min(start, blocks.length);
  const replaced = blocks.slice(at, at + count);
  const from: BlockOrigins = inferOrigins(replaced, items).map((index) => (index === null ? null : at + index));
  const all = blocks.map((_, index) => index);
  const next = blocks.slice();
  next.splice(at, count, ...items);
  return recordOrigins(next, blocks, [...all.slice(0, at), ...from, ...all.slice(at + replaced.length)]);
}

/** Array.filter by index, recorded. */
export function filterBlocks(blocks: string[], keep: (index: number) => boolean): string[] {
  return pickBlocks(blocks, blocks.map((_, index) => index).filter(keep));
}

/** The blocks at `indices`, in that order, recorded. */
export function pickBlocks(blocks: string[], indices: number[]): string[] {
  return recordOrigins(indices.map((index) => blocks[index]), blocks, indices);
}

/** A block remembered across a wait (a drag, a file being converted), during
 * which a peer or the user may add, remove or move blocks. */
export interface BlockAnchor {
  /** The ids down to and including the block, or none once its note was closed. */
  ids: string[];
}

/** Where the anchored block is now, or -1 when it is gone. */
export function anchorIndex(anchor: BlockAnchor, blockIds: string[]): number {
  const id = anchor.ids.at(-1);
  return id === undefined ? -1 : blockIds.indexOf(id);
}

/** The index to insert after so as to land `position` the anchored block. When
 * it is gone, that is the nearest block above it that is left. */
export function insertionIndex(anchor: BlockAnchor, position: "before" | "after", blockIds: string[]): number {
  const index = anchorIndex(anchor, blockIds);
  if (index >= 0) return position === "after" ? index : index - 1;
  const above = anchor.ids.findLast((id) => blockIds.includes(id));
  return above === undefined ? -1 : blockIds.indexOf(above);
}

export type OrderOp =
  | { type: "delete"; index: number; count: number }
  | { type: "insert"; index: number; ids: string[] };

export interface BlockReconciliation {
  ids: string[];
  /** ids present before this change that are no longer present after it — safe to drop from the content map. */
  removedIds: string[];
  /** exact (id, value) pairs that need writing to the content map. */
  contentWrites: { id: string; value: string }[];
  /** positional insert/delete ops that replay the old order array into the new one, in order.
   * A moved block is deleted and inserted again under the same id. */
  orderOps: OrderOp[];
}

export function reconcileBlockIds(
  prevIds: string[],
  prevValues: string[],
  nextValues: string[],
  makeId: () => string,
  origins: BlockOrigins = inferOrigins(prevValues, nextValues),
): BlockReconciliation {
  const ids: string[] = [];
  const contentWrites: { id: string; value: string }[] = [];
  origins.forEach((from, i) => {
    const id = from === null ? makeId() : prevIds[from];
    ids.push(id);
    if (from === null || prevValues[from] !== nextValues[i]) contentWrites.push({ id, value: nextValues[i] });
  });
  const used = new Set(origins);
  const removedIds = prevIds.filter((_, index) => !used.has(index));

  // Replay as deletes and inserts around the blocks that stay in place. `pos`
  // is where we are in the order array as it is being transformed.
  const orderOps: OrderOp[] = [];
  const staying = longestIncreasing(origins);
  let pos = 0;
  let prev = 0;
  let inserted: string[] = [];
  const closeGap = (until: number) => {
    if (until > prev) orderOps.push({ type: "delete", index: pos, count: until - prev });
    if (inserted.length) orderOps.push({ type: "insert", index: pos, ids: inserted });
    pos += inserted.length;
    inserted = [];
  };
  origins.forEach((from, i) => {
    if (from === null || !staying.has(from)) {
      inserted.push(ids[i]);
      return;
    }
    closeGap(from);
    prev = from + 1;
    pos++;
  });
  closeGap(prevIds.length);
  return { ids, removedIds, contentWrites, orderOps };
}

/** The most blocks that are still in their old relative order: all others moved. */
function longestIncreasing(origins: BlockOrigins): Set<number> {
  const tails: number[] = []; // tails[n] ends the best run of n + 1 blocks so far
  const before = new Map<number, number | undefined>();
  for (const from of origins) {
    if (from === null) continue;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < from) lo = mid + 1;
      else hi = mid;
    }
    before.set(from, tails[lo - 1]);
    tails[lo] = from;
  }
  const staying = new Set<number>();
  for (let from = tails.at(-1); from !== undefined; from = before.get(from)) staying.add(from);
  return staying;
}

export function inferOrigins(prevValues: string[], nextValues: string[]): BlockOrigins {
  return prevValues.length === nextValues.length
    ? matchSameCount(prevValues, nextValues)
    : matchCommon(prevValues, nextValues);
}

// Same block count: usually one block was edited in place. When several
// differ, those that only changed places are found by their text.
function matchSameCount(prevValues: string[], nextValues: string[]): BlockOrigins {
  const changed = nextValues.map((_, i) => i).filter((i) => prevValues[i] !== nextValues[i]);
  const origins: BlockOrigins = nextValues.map((_, i) => i);
  if (changed.length < 2) return origins;
  const free = new Map<string, number[]>();
  for (const i of changed) {
    const same = free.get(prevValues[i]);
    if (same) same.push(i);
    else free.set(prevValues[i], [i]);
  }
  const moved = new Set<number>();
  const rest: number[] = [];
  for (const i of changed) {
    const from = free.get(nextValues[i])?.shift();
    if (from === undefined) rest.push(i);
    else moved.add(origins[i] = from);
  }
  for (const i of rest) if (moved.has(i)) origins[i] = null;
  return origins;
}

// Longest-common-subsequence match on block content.
// Blocks are typically few dozen at most, so the O(n*m) DP table is cheap.
function matchCommon(prevValues: string[], nextValues: string[]): BlockOrigins {
  const n = prevValues.length;
  const m = nextValues.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        prevValues[i] === nextValues[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const origins: BlockOrigins = new Array(m).fill(null);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (prevValues[i] === nextValues[j] && dp[i][j] === dp[i + 1][j + 1] + 1) origins[j++] = i++;
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return origins;
}
