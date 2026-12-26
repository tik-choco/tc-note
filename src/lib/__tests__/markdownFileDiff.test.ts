import { describe, expect, it } from "vitest";
import { diffMarkdownFiles } from "../markdownFileDiff";

const file = (path: string, contentHash = "dummy") => ({ path, contentHash });
const unchanged = { added: [], edited: [], deleted: [], renamed: [] };

describe("diffMarkdownFiles", () => {
  it("reports each change once in a mixed scan", () => {
    const previous = [
      file("draft.md"), file("edit.md", "dummy-old"), file("gone.md", "dummy-gone"),
    ];
    const current = [
      file("new.md", "dummy-new"), file("edit.md", "dummy-edit"), file("archive/final.md"),
    ];
    expect(diffMarkdownFiles(previous, current)).toEqual({
      added: ["new.md"],
      edited: ["edit.md"],
      deleted: ["gone.md"],
      renamed: [{ from: "draft.md", to: "archive/final.md" }],
    });
  });

  it("ignores scan order and entry object identity", () => {
    expect(diffMarkdownFiles([], [])).toEqual(unchanged);
    expect(diffMarkdownFiles(
      [file("a.md"), file("b.md")],
      [file("b.md"), file("a.md")],
    )).toEqual(unchanged);
  });

  it("distinguishes identical names in different directories", () => {
    expect(diffMarkdownFiles(
      [file("a/note.md"), file("b/note.md")],
      [file("b/note.md", "dummy-edited"), file("a/note.md")],
    )).toEqual({ ...unchanged, edited: ["b/note.md"] });
  });

  it("excludes unchanged paths before matching rename candidates", () => {
    expect(diffMarkdownFiles(
      [file("keep.md"), file("old.md")],
      [file("keep.md"), file("new.md")],
    )).toEqual({ ...unchanged, renamed: [{ from: "old.md", to: "new.md" }] });
  });

  it.each([
    { deleted: ["a.md"], added: ["b.md", "c.md"] },
    { deleted: ["a.md", "b.md"], added: ["c.md"] },
    { deleted: ["a.md", "b.md"], added: ["c.md", "d.md"] },
  ])("keeps ambiguous matches separate for $deleted and $added", ({ deleted, added }) => {
    expect(diffMarkdownFiles(
      deleted.map(path => file(path)),
      added.map(path => file(path)),
    )).toEqual({ ...unchanged, deleted, added });
  });
});
