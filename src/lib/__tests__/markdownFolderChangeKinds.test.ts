import { describe, expect, it, vi } from "vitest";
import { initialMarkdownFolderState, markdownFolderReducer } from "../markdownFolderState";
import { watchMarkdownFolder } from "../watchMarkdownFolder";

// Interim metric in docs/note-workspace-roadmap.md: one case per change kind, n/4.
// Simulated folder only. This does not count towards the real-browser goal.
describe("simulated Markdown folder change kinds", () => {
  it.each<{ kind: string; after: Record<string, string>; selected: string | null }>([
    { kind: "add", after: { "note.md": "dummy", "keep.md": "keep", "new.md": "new" }, selected: "note.md" },
    { kind: "edit", after: { "note.md": "edited", "keep.md": "keep" }, selected: "note.md" },
    { kind: "delete", after: { "keep.md": "keep" }, selected: null },
    { kind: "rename", after: { "renamed.md": "dummy", "keep.md": "keep" }, selected: "renamed.md" },
  ])("$kind reaches the display state without selecting the folder again", async ({ after, selected }) => {
    let disk: Record<string, string> = { "note.md": "dummy", "keep.md": "keep" };
    let state = initialMarkdownFolderState;
    const onError = vi.fn();
    const contents = () => Object.fromEntries(state.files.map(file => [file.path, file.content]));
    const stop = watchMarkdownFolder({
      kind: "directory",
      name: "dummy",
      async *values() {
        for (const [name, content] of Object.entries(disk)) {
          yield { kind: "file" as const, name, getFile: async () => new Blob([content]) };
        }
      },
    }, {
      intervalMs: 1,
      onUpdate(files, diff) { state = markdownFolderReducer(state, { type: "update", files, diff }); },
      onError,
    });

    try {
      await vi.waitFor(() => expect(contents()).toEqual(disk));
      state = markdownFolderReducer(state, { type: "select", path: "note.md" });
      expect(state.selected?.content).toBe("dummy");

      disk = after;
      await vi.waitFor(() => expect(contents()).toEqual(after));
      expect(state.selected?.path ?? null).toBe(selected);
      expect(state.selected?.content).toBe(selected === null ? undefined : after[selected]);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });
});
