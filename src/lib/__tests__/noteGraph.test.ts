import { describe, expect, it } from "vitest";
import type { NoteMeta } from "../mistlib";
import { buildNoteLinks, layoutNoteGraph, nearbyNoteIds, visibleGraphNotes } from "../noteGraph";

function note(id: string, title = id, folderId: string | null = null): NoteMeta {
  return { id, title, folderId, cid: null, updatedAt: 0, favorite: false, preview: "" };
}

describe("note graph", () => {
  it("resolves wiki titles and aliases while ignoring links in code and deduplicating relationships", () => {
    const notes = [note("1", "Café"), note("2", "Source"), note("3", "Ignored")];
    const bodies = new Map([
      ["2", "See [[Cafe\u0301|Reference]] and [[Café]]. `[[Ignored]]` [[Unknown]] [[Source]]"],
      ["1", "[[Source]]"],
    ]);
    expect(buildNoteLinks(notes, bodies)).toEqual([{ from: "1", to: "2" }]);
  });

  it("uses the same duplicate-title resolution as the editor before visibility filtering", () => {
    const notes = [note("1", "Target", "templates"), note("2", "Target"), note("3")];
    expect(buildNoteLinks(notes, new Map([["3", "[[Target]]"]]))).toEqual([{ from: "1", to: "3" }]);
  });

  it("finds neighbors in either link direction up to two hops, even with cycles", () => {
    const links = [
      { from: "a", to: "b" }, { from: "c", to: "b" }, { from: "c", to: "d" },
      { from: "b", to: "e" }, { from: "a", to: "e" }, { from: "f", to: "g" },
    ];
    expect([...nearbyNoteIds("a", links)].sort()).toEqual(["a", "b", "c", "e"]);
    expect([...nearbyNoteIds("g", links)].sort()).toEqual(["f", "g"]);
    expect([...nearbyNoteIds("unlinked", links)]).toEqual(["unlinked"]);
  });

  it("hides templates and periodic notes except for the active one", () => {
    const folders = [{ id: "templates", name: "テンプレート", parentId: null }];
    const hidden = [note("template", "Daily", "templates"), note("daily-node-2026-12-23"), note("weekly-node-2026-W52")];
    const notes = [note("normal"), ...hidden];
    expect(visibleGraphNotes(notes, folders, null).map(note => note.id)).toEqual(["normal"]);
    for (const { id } of hidden) {
      expect(visibleGraphNotes(notes, folders, id).map(note => note.id)).toEqual(["normal", id]);
    }
  });

  it("places 300 nodes deterministically and finishes the layout within a second", () => {
    const ids = Array.from({ length: 300 }, (_, i) => `note-${i}`);
    const links = ids.slice(1).map((id, i) => ({ from: ids[i], to: id }));
    const start = performance.now();
    const positions = layoutNoteGraph(ids, links);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(positions.size).toBe(300);
    expect([...positions.values()].every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
    expect(layoutNoteGraph([...ids].reverse(), [...links].reverse())).toEqual(positions);
  });
});
