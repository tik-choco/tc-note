import { describe, expect, it } from "vitest";
import { initialMarkdownFolderState, markdownFolderReducer } from "../markdownFolderState";
import type { MarkdownFileDiff } from "../markdownFileDiff";
import type { MarkdownFile } from "../readMarkdownFolder";

function note(path: string, content: string): MarkdownFile {
  return { path, content, contentHash: "dummy-hash-" + content };
}

const first = note("a/note.md", "dummy first");
const second = note("b/note.md", "dummy second");

function watch() {
  let state = initialMarkdownFolderState;
  return {
    onUpdate(files: readonly MarkdownFile[], changes: Partial<MarkdownFileDiff> | null) {
      const diff = changes && { added: [], edited: [], deleted: [], renamed: [], ...changes };
      state = markdownFolderReducer(state, { type: "update", files, diff });
      return state;
    },
    onError(error: unknown) {
      state = markdownFolderReducer(state, { type: "error", error });
      return state;
    },
    select(path: string | null) {
      state = markdownFolderReducer(state, { type: "select", path });
      return state;
    },
  };
}

describe("markdownFolderReducer", () => {
  it("keeps selection by relative path when adding, editing and removing same-named notes", () => {
    const { onUpdate, select } = watch();
    expect(onUpdate([second], null)).toEqual({ files: [second], selected: null });
    expect(select(second.path).selected).toBe(second);
    expect(onUpdate([first, second], { added: [first.path] })).toEqual({
      files: [first, second], selected: second,
    });
    const edited = note(second.path, "dummy edited");
    expect(onUpdate([first, edited], { edited: [second.path] })).toEqual({
      files: [first, edited], selected: edited,
    });
    expect(onUpdate([edited], { deleted: [first.path] })).toEqual({
      files: [edited], selected: edited,
    });
    expect(select(null).selected).toBeNull();
  });

  it("follows the selected rename and clears selection on deletion even with a replacement", () => {
    const { onUpdate, select } = watch();
    onUpdate([first, second], null);
    select(second.path);
    const moved = note("other/renamed.markdown", second.content);
    expect(onUpdate([first, moved], {
      renamed: [{ from: second.path, to: moved.path }],
    })).toEqual({ files: [first, moved], selected: moved });

    const replacement = note(second.path, "dummy replacement");
    expect(onUpdate([first, replacement], {
      deleted: [moved.path], added: [replacement.path],
    })).toEqual({ files: [first, replacement], selected: null, missing: moved.path });
    // Saving by removing and writing again must not lose the reader's place.
    expect(onUpdate([first, moved], { added: [moved.path] })).toEqual({ files: [first, moved], selected: moved });
    onUpdate([first], { deleted: [moved.path] });
    expect(select(moved.path).selected).toBeNull();
  });

  it("preserves the last display on read errors and resumes with the next successful scan", () => {
    const { onUpdate, onError, select } = watch();
    const failure = new Error("dummy read failure");
    expect(onError(failure)).toBe(initialMarkdownFolderState);
    onUpdate([first, second], null);
    const previous = select(first.path);
    expect(onError(failure)).toBe(previous);
    expect(previous).toEqual({ files: [first, second], selected: first });
    const empty = note(first.path, "");
    expect(onUpdate([empty, second], { edited: [first.path] }).selected).toBe(empty);
  });

  it("starts a new watch without carrying selection across folders", () => {
    const { onUpdate, select } = watch();
    onUpdate([first], null);
    select(first.path);
    const unrelated = note(first.path, "dummy unrelated");
    expect(onUpdate([unrelated], null)).toEqual({ files: [unrelated], selected: null });
  });
});
