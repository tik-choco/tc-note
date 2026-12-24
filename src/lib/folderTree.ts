// Navigating and rearranging nested folders, including what a move means for
// sharing: everything inside a shared folder is shared with it.
import { createFolder, deleteFolder, listFolders, setFolderParent, setFolderRoom, setNoteFolder, type Folder, type NoteMeta } from "./mistlib";
import { createLocalStore, isRecord } from "./localStore";
import { folderRestorePending } from "./vault/folderLifecycle";

/** From the outermost ancestor down to the folder itself. */
export function folderPath(folders: readonly Folder[], id: string | null): Folder[] {
  const path: Folder[] = [];
  for (let next = id; next !== null;) {
    const folder = folders.find(f => f.id === next);
    if (!folder || path.includes(folder)) break;
    path.unshift(folder);
    next = folder.parentId;
  }
  return path;
}

/** The nearest shared folder at or above `id`. */
export function sharedFolderFor(folders: readonly Folder[], id: string | null): Folder | undefined {
  return folderPath(folders, id).reverse().find(folder => folder.shared);
}

/** The folder and everything nested in it, parents first. */
export function folderSubtree(folders: readonly Folder[], id: string): Folder[] {
  const root = folders.find(folder => folder.id === id);
  if (!root) return [];
  const found = [root];
  for (const parent of found) {
    for (const folder of folders) if (folder.parentId === parent.id && !found.includes(folder)) found.push(folder);
  }
  return found;
}

/** Gives folders that were only shared through a parent new private rooms, so
 * former participants stop receiving them, and puts them back in place. */
function revokeSubtree(id: string, parentId: string | null, beforeRevoke?: (folder: Folder) => void): boolean {
  const subtree = folderSubtree(listFolders(), id).filter(folder => folder.id === id || !folder.shared);
  if (subtree.some(folder => folderRestorePending(folder.roomId))) return false;
  for (const folder of subtree) {
    beforeRevoke?.(folder);
    setFolderRoom(folder.id, null);
  }
  for (const folder of subtree) setFolderParent(folder.id, folder.id === id ? parentId : folder.parentId);
  return true;
}

/** Returns false when the folder cannot move there. */
export function moveFolder(id: string, parentId: string | null, beforeRevoke?: (folder: Folder) => void): boolean {
  const folders = listFolders();
  const folder = folders.find(f => f.id === id);
  if (!folder || folder.parentId === parentId) return false;
  if (folderSubtree(folders, id).some(f => f.id === parentId)) return false;
  if (parentId !== null && !folders.some(f => f.id === parentId)) return false;
  const from = sharedFolderFor(folders, folder.parentId);
  if (from && !folder.shared && from.id !== sharedFolderFor(folders, parentId)?.id) return revokeSubtree(id, parentId, beforeRevoke);
  setFolderParent(id, parentId);
  return true;
}

/** Stops sharing a folder and all it contains. Inside another shared folder it
 * would stay shared, so it moves next to that folder instead. */
export function stopSharingFolder(id: string, beforeRevoke?: (folder: Folder) => void): boolean {
  const folders = listFolders();
  const folder = folders.find(f => f.id === id);
  if (!folder) return false;
  const outermost = folderPath(folders, folder.parentId).find(f => f.shared);
  return revokeSubtree(id, outermost ? outermost.parentId : folder.parentId, beforeRevoke);
}

// --- sharing a single page -------------------------------------------------
// Rooms belong to folders, so a shared page lives alone in a folder of its own.
// This device remembers which folders those are and lists only the page.
const pageShares = createLocalStore<Record<string, string>>("tc-note:page-shares", raw =>
  isRecord(raw) ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string")) : {}, "entries");

/** Folder id -> the note it was made for. */
export const usePageShares = pageShares.use;

/** The page a folder exists for, while that page is still the only thing in it. */
export function sharedPageOf(folder: Folder, notes: readonly NoteMeta[], folders: readonly Folder[]): string | null {
  const noteId = Object.hasOwn(pageShares.get(), folder.id) ? pageShares.get()[folder.id] : null;
  if (!noteId || !folder.shared || folders.some(f => f.parentId === folder.id)) return null;
  const inside = notes.filter(note => note.folderId === folder.id);
  return inside.length === 1 && inside[0].id === noteId ? noteId : null;
}

/** Puts the page in its own shared folder and returns that folder. */
export function sharePage(note: NoteMeta): Folder {
  const parentId = listFolders().some(folder => folder.id === note.folderId) ? note.folderId : null;
  const { id, roomId } = createFolder(note.title || "Untitled", parentId);
  setNoteFolder(note.id, id);
  setFolderRoom(id, roomId!);
  pageShares.update(shares => ({ ...shares, [id]: note.id }));
  return listFolders().find(folder => folder.id === id)!;
}

/** Moves the page back to where its folder was and removes that folder. */
export function stopSharingPage(folderId: string, beforeRevoke?: (folder: Folder) => void): boolean {
  const noteId = pageShares.get()[folderId];
  if (!stopSharingFolder(folderId, beforeRevoke)) return false;
  const folder = listFolders().find(f => f.id === folderId);
  if (noteId && folder) {
    setNoteFolder(noteId, folder.parentId);
    deleteFolder(folderId);
  }
  pageShares.update(({ [folderId]: _stopped, ...rest }) => rest);
  return true;
}
