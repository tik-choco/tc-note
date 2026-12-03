import type { NoteMeta } from "../mistlib";

export function folderSurvivesDeletion(folderAt: number, contentAt: number, deletedAt: number) {
  return Math.max(folderAt, contentAt) > deletedAt;
}

export function latestNoteEdits(notes: readonly { folderId: string | null; updatedAt: number }[]) {
  const edits = new Map<string, number>();
  for (const note of notes) {
    if (note.folderId !== null) edits.set(note.folderId, Math.max(edits.get(note.folderId) ?? 0, note.updatedAt));
  }
  return edits;
}
export function unfileDeletedFolderNote(note: NoteMeta, deletedAt: number): NoteMeta {
  const updatedAt = Math.max(note.updatedAt + 1, deletedAt);
  return { ...note, folderId: null, updatedAt, membershipAt: updatedAt,
    unfiledByFolderDeletion: note.folderId! };
}

export function refileDeletedFolderNote(note: NoteMeta, folderId: string): NoteMeta {
  const { unfiledByFolderDeletion: _deletedFolder, ...meta } = note;
  return { ...meta, folderId };
}
