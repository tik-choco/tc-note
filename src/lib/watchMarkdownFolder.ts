import { diffMarkdownFiles, type MarkdownFileDiff, type MarkdownFileEntry } from "./markdownFileDiff";
import { readMarkdownFolder, type MarkdownFile, type MarkdownReadCache } from "./readMarkdownFolder";

interface WatchOptions {
  intervalMs: number;
  /** The first successful scan has a null diff, even after failed attempts. */
  onUpdate(files: readonly MarkdownFile[], diff: MarkdownFileDiff | null): void;
  onError(error: unknown): void;
  /** Every successful scan, changed or not, so an earlier error can be cleared. */
  onScanned?(): void;
}

/**
 * Scan immediately, then wait between completed scans. Unchanged scans are silent.
 * Stop cancels the next scan and discards any in-flight result.
 */
export function watchMarkdownFolder(
  root: Parameters<typeof readMarkdownFolder>[0],
  { intervalMs, onUpdate, onError, onScanned }: WatchOptions,
): () => void {
  const cache: MarkdownReadCache = new Map();
  let previous: MarkdownFileEntry[] | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function scan() {
    try {
      const files = await readMarkdownFolder(root, cache);
      if (stopped) return;
      onScanned?.();
      const diff = previous ? diffMarkdownFiles(previous, files) : null;
      if (diff && !Object.values(diff).some(paths => paths.length)) return;

      // Retain only the comparison data between scans.
      previous = files.map(({ path, contentHash }) => ({ path, contentHash }));
      onUpdate(files, diff);
    } catch (error) {
      if (!stopped) onError(error);
    } finally {
      if (!stopped) timer = setTimeout(scan, intervalMs);
    }
  }

  void scan();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
