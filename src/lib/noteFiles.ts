// Files that are not notes (PDFs, images, tables) shown in the folder tree.
// The bytes go to the same content-addressed store as note bodies. The list is
// kept apart from the notes; vault/dataAdapter.ts backs up both.
import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { notifyDataEdit } from "./dataRevisions";
import { createLocalStore, isRecord } from "./localStore";
import { ensureMistNode } from "./mistNode";
import { nextTimestamp, validTimestamp } from "./vault/metadata";

export interface NoteFile {
  id: string;
  /** Including the extension. */
  name: string;
  type: string;
  size: number;
  /** Empty while the vault has not delivered the bytes yet. */
  cid: string;
  /** null = top level */
  folderId: string | null;
  createdAt: number;
  /** Last edit of this entry; missing until the first one. */
  updatedAt?: number;
  /** Set when the vault first saves the file; see vault/dataState.ts. */
  parts?: string[];
}
export type NoteFileKind = "pdf" | "image" | "table" | "other";

export const MAX_FILE_SIZE = 50 * 1024 * 1024;
export const FILE_ACCEPT = ".pdf,.png,.jpg,.jpeg,.gif,.webp,.svg,.csv,.tsv";

export const FILES_KEY = "tc-note:files";
export const FILE_TOMBSTONES_KEY = "tc-note:file-tombstones";

const store = createLocalStore<NoteFile[]>(FILES_KEY, raw => (Array.isArray(raw) ? raw.filter(isNoteFile) : []));

function isNoteFile(value: unknown): value is NoteFile {
  return isRecord(value) && typeof value.id === "string" && typeof value.name === "string" &&
    typeof value.type === "string" && typeof value.size === "number" && typeof value.cid === "string" &&
    (value.folderId === null || typeof value.folderId === "string") && typeof value.createdAt === "number" &&
    (value.updatedAt === undefined || typeof value.updatedAt === "number") &&
    (value.parts === undefined || (Array.isArray(value.parts) && value.parts.every(part => typeof part === "string")));
}

const tombstones = createLocalStore<Record<string, number>>(FILE_TOMBSTONES_KEY, raw => isRecord(raw)
  ? Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, number] => validTimestamp(entry[1], Infinity))) : {});

export const listFiles = store.get;
export const readFileTombstones = tombstones.get;
export const useNoteFiles = store.use;

export function getFile(id: string): NoteFile | undefined {
  return store.get().find(file => file.id === id);
}

export function fileKind(file: Pick<NoteFile, "name" | "type">): NoteFileKind {
  const name = file.name.toLowerCase();
  if (name.endsWith(".pdf") || file.type === "application/pdf") return "pdf";
  if (/\.(png|jpe?g|gif|webp|svg)$/.test(name) || file.type.startsWith("image/")) return "image";
  if (/\.(csv|tsv)$/.test(name) || file.type === "text/csv" || file.type === "text/tab-separated-values") return "table";
  return "other";
}

export async function addFile(file: File, folderId: string | null): Promise<NoteFile> {
  if (file.size > MAX_FILE_SIZE) throw new Error("FILE_TOO_LARGE");
  if (fileKind(file) === "other") throw new Error("FILE_UNSUPPORTED");
  const bytes = new Uint8Array(await file.arrayBuffer());
  await ensureMistNode();
  const cid = await storage_add(file.name, bytes);
  const added: NoteFile = {
    id: crypto.randomUUID(), name: file.name, type: file.type, size: file.size, cid, folderId, createdAt: Date.now(),
  };
  store.update(files => [...files, added]);
  notifyDataEdit();
  return added;
}

export async function readFileBytes(id: string): Promise<Uint8Array<ArrayBuffer>> {
  const file = getFile(id);
  if (!file) throw new Error("FILE_MISSING");
  await ensureMistNode();
  // Copied, because pdf.js transfers the buffer it is given to its worker.
  return new Uint8Array(await storage_get(file.cid));
}

/** For changes that are not edits: it leaves the revision alone. Return the same object to keep a file. */
export function patchFiles(patch: (file: NoteFile) => NoteFile): void {
  const files = store.get();
  const next = files.map(patch);
  if (next.some((file, i) => file !== files[i])) store.set(next);
}

const revisionOf = (file: NoteFile) => file.updatedAt ?? file.createdAt;

export function moveFile(id: string, folderId: string | null): void {
  patchFiles(file => (file.id === id ? { ...file, folderId, updatedAt: nextTimestamp(revisionOf(file)) } : file));
  notifyDataEdit();
}

/** Only the list entry goes, so `restoreFile` can undo it. */
export function removeFile(id: string): void {
  const file = getFile(id);
  if (!file) return;
  tombstones.update(deleted => ({ ...deleted, [id]: nextTimestamp(revisionOf(file)) }));
  store.update(files => files.filter(other => other.id !== id));
  notifyDataEdit();
}

export function restoreFile(file: NoteFile): void {
  if (getFile(file.id)) return;
  const { [file.id]: deletedAt = 0, ...deleted } = tombstones.get();
  store.update(files => [...files, { ...file, updatedAt: nextTimestamp(revisionOf(file), deletedAt) }]);
  tombstones.set(deleted);
  notifyDataEdit();
}
