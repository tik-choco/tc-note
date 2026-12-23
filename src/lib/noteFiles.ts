// Files that are not notes (PDFs, images, tables) shown in the folder tree.
// The bytes go to the same content-addressed store as note bodies; the list is
// device-local, so notes, folders, backups and folder sync keep their formats.
import { storage_add, storage_get } from "@tik-choco/mistlib-web";
import { createLocalStore, isRecord } from "./localStore";
import { ensureMistNode } from "./mistNode";

export interface NoteFile {
  id: string;
  /** Including the extension. */
  name: string;
  type: string;
  size: number;
  cid: string;
  /** null = top level */
  folderId: string | null;
  createdAt: number;
}
export type NoteFileKind = "pdf" | "image" | "table" | "other";

export const MAX_FILE_SIZE = 50 * 1024 * 1024;
export const FILE_ACCEPT = ".pdf,.png,.jpg,.jpeg,.gif,.webp,.svg,.csv,.tsv";

const store = createLocalStore<NoteFile[]>("tc-note:files", raw => (Array.isArray(raw) ? raw.filter(isNoteFile) : []));

function isNoteFile(value: unknown): value is NoteFile {
  return isRecord(value) && typeof value.id === "string" && typeof value.name === "string" &&
    typeof value.type === "string" && typeof value.size === "number" && typeof value.cid === "string" &&
    (value.folderId === null || typeof value.folderId === "string") && typeof value.createdAt === "number";
}

export const listFiles = store.get;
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
  return added;
}

export async function readFileBytes(id: string): Promise<Uint8Array<ArrayBuffer>> {
  const file = getFile(id);
  if (!file) throw new Error("FILE_MISSING");
  await ensureMistNode();
  // Copied, because pdf.js transfers the buffer it is given to its worker.
  return new Uint8Array(await storage_get(file.cid));
}

export function moveFile(id: string, folderId: string | null): void {
  store.update(files => files.map(file => (file.id === id ? { ...file, folderId } : file)));
}

/** Only the list entry goes, so `restoreFile` can undo it. */
export function removeFile(id: string): void {
  store.update(files => files.filter(file => file.id !== id));
}

export function restoreFile(file: NoteFile): void {
  store.update(files => (files.some(other => other.id === file.id) ? files : [...files, file]));
}
