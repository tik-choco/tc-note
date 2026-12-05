import { describe, expect, it } from "vitest";
import { CollabSession } from "../../lib/collab";
import { planBlockIds, preserveActiveEdit, replayJoinEdits } from "../useCollab";

describe("planBlockIds", () => {
  it("gives a split block the same ids while rendering and when writing them", () => {
    let count = 0;
    const makeId = () => `new-${++count}`;
    const ids = ["id-ab", "id-c"];
    const next = ["a", "b", "c"];
    const rendered = planBlockIds(null, ids, ["ab", "c"], next, makeId);
    const written = planBlockIds(rendered, ids, ["ab", "c"], next, makeId);
    expect(written).toBe(rendered);
    expect(written.diff.ids).toEqual(["new-1", "new-2", "id-c"]);
  });

  it("recomputes once the ids it was based on have been replaced", () => {
    const next = ["a"];
    const first = planBlockIds(null, ["id-a"], ["a"], next, () => "x");
    expect(planBlockIds(first, ["remote-a"], ["a"], next, () => "y").diff.ids).toEqual(["remote-a"]);
  });
});

// The active-block preservation rule a remote doc update goes through in
// applyDocToLocalState. The hook itself can't be rendered under this project's
// DOM-less test setup, so the contract is pinned down here on the pure helper.
// The bug this guards: the helper must read the *current* active block / local
// value (the hook now feeds it live refs), and it must match the edited block
// by stable id, not array index, so a peer's edit can't stomp in-progress
// keystrokes or land on the wrong (shifted) block.
describe("preserveActiveEdit", () => {
  it("keeps the local in-progress value in the actively edited block", () => {
    // User is editing block index 1 ("id-b"); they've typed "world!" but the
    // last synced value was "world". The remote update carries "REMOTE" there.
    const result = preserveActiveEdit(
      ["hello", "REMOTE"], // remoteBlocks
      ["id-a", "id-b"], // remoteIds
      1, // activeIndex
      ["id-a", "id-b"], // localIds
      ["hello", "world!"], // localValues (on screen now)
      ["hello", "world"], // lastSyncedValues
    );
    expect(result).toEqual(["hello", "world!"]);
  });

  it("matches the active block by id, not index, when a peer inserted above it", () => {
    // A peer inserted a new first block, so the block the user is editing
    // ("id-b") moved from local index 1 to remote index 2 — the local value
    // must be preserved at its *new* position, not the old index.
    const result = preserveActiveEdit(
      ["inserted", "hello", "REMOTE"], // remoteBlocks
      ["id-x", "id-a", "id-b"], // remoteIds (id-b now at index 2)
      1, // activeIndex (local index of id-b)
      ["id-a", "id-b"], // localIds
      ["hello", "mine"], // localValues
      ["hello", "synced"], // lastSyncedValues
    );
    expect(result).toEqual(["inserted", "hello", "mine"]);
  });

  it("lets an untouched active block pick up the remote edit", () => {
    // Local value equals what was last synced — nothing unsaved to protect, so
    // the remote edit is applied even though this block is 'active'.
    const result = preserveActiveEdit(
      ["hello", "REMOTE"],
      ["id-a", "id-b"],
      1,
      ["id-a", "id-b"],
      ["hello", "same"],
      ["hello", "same"],
    );
    expect(result).toEqual(["hello", "REMOTE"]);
  });

  it("returns the remote blocks unchanged when no block is active", () => {
    const remote = ["hello", "world"];
    expect(preserveActiveEdit(remote, ["id-a", "id-b"], null, ["id-a", "id-b"], ["x", "y"], ["a", "b"])).toBe(
      remote,
    );
  });

  it("does not preserve when the active block id no longer exists remotely", () => {
    // A peer deleted the block the user was editing — there's no target slot
    // to hold the local value in, so the remote result stands unchanged.
    const remote = ["hello"];
    const result = preserveActiveEdit(remote, ["id-a"], 1, ["id-a", "id-b"], ["hello", "gone"], ["hello", "was"]);
    expect(result).toBe(remote);
  });

  it("ignores an active index past the end of the local id list", () => {
    const remote = ["hello"];
    expect(preserveActiveEdit(remote, ["id-a"], 3, ["id-a"], ["hello"], ["hello"])).toBe(remote);
  });
});

describe("edits during the initial folder handshake", () => {
  it("replays local typing over the first remote document and preserves a peer's edit in another block", () => {
    const session = new CollabSession({ name: "Test", color: "#888" });
    try {
      session.seed("note", "Original", ["one", "peer changed two"]);
      replayJoinEdits(session, { title: "Original", blocksSnapshot: ["one", "two"] },
        { title: "Local title", blocksSnapshot: ["local one", "two"] });
      expect(session.meta.get("title")).toBe("Local title");
      expect(session.order.toArray().map(id => session.blockContents.get(id))).toEqual(["local one", "peer changed two"]);
    } finally { session.destroy(); }
  });
});
