import { describe, it, expect } from "vitest";
import { filterBlocks, forgetOrigins, originsSince, pickBlocks, reconcileBlockIds, spliceBlocks, type BlockReconciliation } from "../blockDiff";

function makeId(): () => string {
  let n = 0;
  return () => `new-${n++}`;
}

describe("reconcileBlockIds", () => {
  it("keeps ids and only writes changed content for a same-length edit", () => {
    const result = reconcileBlockIds(
      ["a", "b", "c"],
      ["one", "two", "three"],
      ["one", "TWO", "three"],
      makeId(),
    );
    expect(result.ids).toEqual(["a", "b", "c"]);
    expect(result.contentWrites).toEqual([{ id: "b", value: "TWO" }]);
    expect(result.orderOps).toEqual([]);
    expect(result.removedIds).toEqual([]);
  });

  it("assigns a fresh id and an insert op for a new block", () => {
    const result = reconcileBlockIds(
      ["a", "b"],
      ["one", "two"],
      ["one", "inserted", "two"],
      makeId(),
    );
    expect(result.ids).toEqual(["a", "new-0", "b"]);
    expect(result.contentWrites).toEqual([{ id: "new-0", value: "inserted" }]);
    expect(result.orderOps).toEqual([{ type: "insert", index: 1, ids: ["new-0"] }]);
    expect(result.removedIds).toEqual([]);
  });

  it("produces a delete op and drops the removed id for a deleted block", () => {
    const result = reconcileBlockIds(["a", "b", "c"], ["one", "two", "three"], ["one", "three"], makeId());
    expect(result.ids).toEqual(["a", "c"]);
    expect(result.contentWrites).toEqual([]);
    expect(result.orderOps).toEqual([{ type: "delete", index: 1, count: 1 }]);
    expect(result.removedIds).toEqual(["b"]);
  });

  it("splits one block into two (delete old, insert both new)", () => {
    const result = reconcileBlockIds(["a"], ["one two"], ["one", "two"], makeId());
    expect(result.ids).toEqual(["new-0", "new-1"]);
    expect(result.removedIds).toEqual(["a"]);
    expect(result.orderOps).toEqual([
      { type: "delete", index: 0, count: 1 },
      { type: "insert", index: 0, ids: ["new-0", "new-1"] },
    ]);
  });

  it("merges two blocks into one", () => {
    const result = reconcileBlockIds(["a", "b"], ["one", "two"], ["one two"], makeId());
    expect(result.ids).toEqual(["new-0"]);
    expect(result.removedIds).toEqual(["a", "b"]);
    expect(result.orderOps).toEqual([
      { type: "delete", index: 0, count: 2 },
      { type: "insert", index: 0, ids: ["new-0"] },
    ]);
  });

  it("moves the id along with a reordered block, writing no text", () => {
    const result = reconcileBlockIds(["a", "b", "c"], ["one", "two", "three"], ["two", "three", "one"], makeId());
    expect(result.ids).toEqual(["b", "c", "a"]);
    expect(result.contentWrites).toEqual([]);
    expect(result.removedIds).toEqual([]);
    expect(result.orderOps).toEqual([
      { type: "delete", index: 0, count: 1 },
      { type: "insert", index: 2, ids: ["a"] },
    ]);
  });

  it("tells a moved block from one edited at the same time", () => {
    const result = reconcileBlockIds(["a", "b", "c"], ["one", "two", "three"], ["two", "one", "THREE"], makeId());
    expect(result.ids).toEqual(["b", "a", "c"]);
    expect(result.contentWrites).toEqual([{ id: "c", value: "THREE" }]);
  });

  it("follows what an edit recorded where the text is ambiguous", () => {
    const before = ["one", ""];
    const after = spliceBlocks(before, 0, 1, "one", ""); // Enter at the end of "one"
    const result = reconcileBlockIds(["a", "b"], before, after, makeId(), originsSince(before, after));
    expect(result.ids).toEqual(["a", "new-0", "b"]);
    expect(result.orderOps).toEqual([{ type: "insert", index: 1, ids: ["new-0"] }]);
  });

  it("combines the records of several steps, and only back to the list they started from", () => {
    const before = ["", "", "x", ""];
    const step = filterBlocks(before, (index) => index !== 0);
    const after = spliceBlocks(step, 0, 0, "");
    expect(originsSince(before, after)).toEqual([null, 1, 2, 3]);
    expect(originsSince(["", "", "x", ""], after)).toBeUndefined();
    forgetOrigins(after);
    expect(originsSince(before, after)).toBeUndefined();
  });

  it("always yields ops that turn the old order into the new one", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const replay = (ids: string[], result: BlockReconciliation) => {
      const order = ids.slice();
      for (const op of result.orderOps) {
        if (op.type === "delete") order.splice(op.index, op.count);
        else order.splice(op.index, 0, ...op.ids);
      }
      return order;
    };
    for (let round = 0; round < 500; round++) {
      const before = Array.from({ length: random(7) }, () => ["", "x", "y", "z"][random(4)]);
      const ids = before.map((_, i) => `id-${i}`);
      const order = before.map((_, i) => i).filter(() => random(5) > 0).sort(() => random(3) - 1);
      const moved = pickBlocks(before, order);
      const after = spliceBlocks(moved, random(moved.length + 1), random(3), ...["", "new"].slice(random(3)));
      for (const origins of [originsSince(before, after), undefined]) {
        const result = reconcileBlockIds(ids, before, after, makeId(), origins);
        expect(replay(ids, result)).toEqual(result.ids);
        expect(new Set(result.ids).size).toBe(after.length);
        const values = new Map(ids.map((id, i) => [id, before[i]]));
        result.removedIds.forEach((id) => values.delete(id));
        result.contentWrites.forEach(({ id, value }) => values.set(id, value));
        expect(result.ids.map((id) => values.get(id))).toEqual(after);
        expect(values.size).toBe(after.length);
      }
    }
  });
});
