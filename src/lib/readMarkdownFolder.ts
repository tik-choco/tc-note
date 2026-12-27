import type { MarkdownFileEntry } from "./markdownFileDiff";

export interface MarkdownFile extends MarkdownFileEntry {
  readonly content: string;
}

// Only the read operations needed from a FileSystemDirectoryHandle.
interface Directory {
  readonly kind: "directory";
  readonly name: string;
  values(): AsyncIterable<Directory | FileHandle>;
}

interface FileHandle {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<Pick<Blob, "arrayBuffer"> & { readonly lastModified?: number; readonly size?: number }>;
}

/** Files already read, by path, so that later scans only read what changed. */
export type MarkdownReadCache = Map<string, { lastModified: number; size: number; file: MarkdownFile }>;

// A file written again right after a scan can keep its timestamp and size.
const SETTLED_MS = 3000;

/**
 * Reject the whole scan on any error. Callers should keep the last successful
 * listing for diffMarkdownFiles so unreadable entries never look deleted.
 * Hidden folders are skipped: a note moved to .trash is a deleted note.
 */
export async function readMarkdownFolder(root: Directory, cache: MarkdownReadCache = new Map()): Promise<MarkdownFile[]> {
  const files: MarkdownFile[] = [];
  const decoder = new TextDecoder();

  async function visit(directory: Directory, prefix: string): Promise<void> {
    for await (const entry of directory.values()) {
      const path = prefix + entry.name;
      if (entry.kind === "directory") {
        if (!entry.name.startsWith(".")) await visit(entry, path + "/");
      } else if (/\.(md|markdown)$/i.test(entry.name)) {
        files.push(await read(entry, path));
      }
    }
  }

  async function read(entry: FileHandle, path: string): Promise<MarkdownFile> {
    const startedAt = Date.now();
    const blob = await entry.getFile();
    const { lastModified, size } = blob;
    const known = cache.get(path);
    if (known && known.lastModified === lastModified && known.size === size) return known.file;

    const bytes = await blob.arrayBuffer();
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    const contentHash = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    const file = { path, content: decoder.decode(bytes), contentHash };
    if (lastModified !== undefined && size !== undefined && startedAt - lastModified > SETTLED_MS) {
      cache.set(path, { lastModified, size, file });
    } else {
      cache.delete(path);
    }
    return file;
  }

  await visit(root, "");
  const paths = new Set(files.map(file => file.path));
  for (const path of cache.keys()) if (!paths.has(path)) cache.delete(path);
  return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
