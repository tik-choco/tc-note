import type { Folder, NoteMeta } from "./mistlib";
import type { NoteFile } from "./noteFiles";

export type DocRef = string;

type Node = { key: string; name: string; parentId: string | null };
export type FileTreeNode =
  | (Node & { kind: "folder"; folder: Folder })
  | (Node & { kind: "note"; note: NoteMeta; ref: DocRef; sharedFolderId: string | null })
  | (Node & { kind: "file"; file: NoteFile; ref: DocRef });

export type FolderNode = Extract<FileTreeNode, { kind: "folder" }>;
export type NoteNode = Extract<FileTreeNode, { kind: "note" }>;

interface FileTreeModel {
  children: ReadonlyMap<string | null, readonly FileTreeNode[]>;
  folders: ReadonlyMap<string, FolderNode>;
  notes: ReadonlyMap<string, NoteNode>;
  rawParents: ReadonlyMap<string, string | null>;
}

export interface FileTreeRow {
  node: FileTreeNode;
  level: number;
  position: number;
  siblingCount: number;
}

export const MAX_INDENT = 5;

function compareNodes(a: FileTreeNode, b: FileTreeNode): number {
  if (a.kind === "folder" && b.kind === "folder") return a.name.localeCompare(b.name);
  if (a.kind === "folder") return -1;
  if (b.kind === "folder") return 1;
  const updated = (node: NoteNode | Extract<FileTreeNode, { kind: "file" }>) =>
    node.kind === "note" ? node.note.updatedAt : node.file.createdAt;
  return updated(b) - updated(a) || a.name.localeCompare(b.name);
}

function normalizeParents(rawParents: ReadonlyMap<string, string | null>): Map<string, string | null> {
  const parents = new Map<string, string | null>();
  for (const id of rawParents.keys()) {
    const path = new Set<string>();
    let next: string | null = id;
    while (next !== null && rawParents.has(next) && !parents.has(next) && !path.has(next)) {
      path.add(next);
      next = rawParents.get(next) ?? null;
    }

    // A cycle has no natural root, so each member starts at the top level.
    for (const child of path) {
      const parent = rawParents.get(child) ?? null;
      parents.set(child, parent !== null && rawParents.has(parent) ? parent : null);
    }
    if (next !== null && path.has(next)) {
      let member: string = next;
      do {
        parents.set(member, null);
        member = rawParents.get(member)!;
      } while (member !== next);
    }
  }
  return parents;
}

export function buildFileTree(
  notes: readonly NoteMeta[],
  folders: readonly Folder[],
  files: readonly NoteFile[],
  sharedPages: ReadonlyMap<string, string>,
): FileTreeModel {
  const rawParents = new Map(folders.map(folder => [folder.id, folder.parentId]));
  const parents = normalizeParents(rawParents);
  const parentOf = (id: string | null) => id !== null && parents.has(id) ? id : null;
  const children = new Map<string | null, FileTreeNode[]>();
  const folderNodes = new Map<string, FolderNode>();
  const noteNodes = new Map<string, NoteNode>();

  function add(node: FileTreeNode) {
    const siblings = children.get(node.parentId);
    if (siblings) siblings.push(node);
    else children.set(node.parentId, [node]);
  }

  for (const folder of folders) {
    if (sharedPages.has(folder.id)) continue;
    const node: FolderNode = {
      key: `folder:${folder.id}`, kind: "folder", name: folder.name, parentId: parents.get(folder.id) ?? null, folder,
    };
    folderNodes.set(folder.id, node);
    add(node);
  }
  for (const note of notes) {
    const sharedFolderId = note.folderId !== null && sharedPages.get(note.folderId) === note.id ? note.folderId : null;
    const node: NoteNode = {
      key: `note:${note.id}`, kind: "note", name: note.title, note, ref: note.id, sharedFolderId,
      parentId: sharedFolderId === null ? parentOf(note.folderId) : parents.get(sharedFolderId) ?? null,
    };
    noteNodes.set(note.id, node);
    add(node);
  }
  for (const file of files) {
    const ref = `file:${file.id}`;
    const folderId = parentOf(file.folderId);
    add({
      key: ref, ref, kind: "file", name: file.name, file,
      parentId: folderId !== null && sharedPages.has(folderId) ? parents.get(folderId) ?? null : folderId,
    });
  }
  for (const siblings of children.values()) siblings.sort(compareNodes);
  return { children, folders: folderNodes, notes: noteNodes, rawParents };
}

export function flattenFileTree(
  tree: FileTreeModel, folderId: string | null, expanded: ReadonlySet<string>, query: string,
): FileTreeRow[] {
  const match = query.trim().toLocaleLowerCase();
  if (match) {
    const nodes = [...tree.children.values()].flat().filter(node =>
      node.name.toLocaleLowerCase().includes(match) ||
      (node.kind === "note" && node.note.preview.toLocaleLowerCase().includes(match)),
    ).sort(compareNodes);
    return nodes.map((node, i) => ({ node, level: 1, position: i + 1, siblingCount: nodes.length }));
  }

  const rows: FileTreeRow[] = [];
  const stack: FileTreeRow[] = [];
  function pushChildren(parentId: string | null, level: number) {
    const children = tree.children.get(parentId) ?? [];
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ node: children[i], level, position: i + 1, siblingCount: children.length });
    }
  }
  pushChildren(folderId, 1);
  while (stack.length > 0) {
    const row = stack.pop()!;
    rows.push(row);
    if (row.node.kind === "folder" && expanded.has(row.node.folder.id)) {
      pushChildren(row.node.folder.id, row.level + 1);
    }
  }
  return rows;
}

export function canDropInFolder(
  tree: FileTreeModel, targetId: string | null, movingFolderIds: readonly string[] = [],
): boolean {
  if (targetId === null) return true;
  if (!tree.folders.has(targetId)) return false;

  const moving = new Set(movingFolderIds);
  const visited = new Set<string>();
  for (let id: string | null = targetId; id !== null && tree.rawParents.has(id) && !visited.has(id); id = tree.rawParents.get(id) ?? null) {
    if (moving.has(id)) return false;
    visited.add(id);
  }
  return true;
}
