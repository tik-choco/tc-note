import type { MarkdownFileDiff } from "./markdownFileDiff";
import type { MarkdownFile } from "./readMarkdownFolder";

export interface MarkdownFolderState {
  readonly files: readonly MarkdownFile[];
  /** Always an entry from the current listing, including its latest content. */
  readonly selected: MarkdownFile | null;
  /** Path of the file that was being read when it left the folder. */
  readonly missing?: string;
}

export const initialMarkdownFolderState: MarkdownFolderState = { files: [], selected: null };

type MarkdownFolderAction =
  | { type: "select"; path: string | null }
  | { type: "update"; files: readonly MarkdownFile[]; diff: MarkdownFileDiff | null }
  | { type: "error"; error: unknown };

export function markdownFolderReducer(
  state: MarkdownFolderState,
  action: MarkdownFolderAction,
): MarkdownFolderState {
  switch (action.type) {
    case "error":
      return state;
    case "select":
      return selectFile(state.files, action.path);
    case "update": {
      // A null diff starts a new watch, which may have unrelated files at the same paths.
      if (!action.diff) return { files: action.files, selected: null };
      // Some editors save by removing the file and writing it again.
      const path = state.selected?.path ?? state.missing;
      if (path === undefined) return { files: action.files, selected: null };
      const rename = action.diff.renamed.find(change => change.from === path);
      const next = selectFile(action.files, rename?.to ?? path);
      return next.selected ? next : { ...next, missing: path };
    }
  }
}

function selectFile(files: readonly MarkdownFile[], path: string | null): MarkdownFolderState {
  return { files, selected: files.find(file => file.path === path) ?? null };
}
