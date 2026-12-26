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
  getFile(): Promise<Pick<Blob, "arrayBuffer">>;
}

/**
 * Reject the whole scan on any error. Callers should keep the last successful
 * listing for diffMarkdownFiles so unreadable entries never look deleted.
 */
export async function readMarkdownFolder(root: Directory): Promise<MarkdownFile[]> {
  const files: MarkdownFile[] = [];
  const decoder = new TextDecoder();

  async function visit(directory: Directory, prefix: string): Promise<void> {
    for await (const entry of directory.values()) {
      const path = prefix + entry.name;
      if (entry.kind === "directory") {
        await visit(entry, path + "/");
      } else if (/\.(md|markdown)$/i.test(entry.name)) {
        const file = await entry.getFile();
        const bytes = await file.arrayBuffer();
        const hash = await crypto.subtle.digest("SHA-256", bytes);
        const contentHash = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
        files.push({ path, content: decoder.decode(bytes), contentHash });
      }
    }
  }

  await visit(root, "");
  return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
