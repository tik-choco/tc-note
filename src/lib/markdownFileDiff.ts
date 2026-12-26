/** One entry per relative path in an already filtered Markdown listing. */
export interface MarkdownFileEntry {
  readonly path: string;
  /** Digest of the file contents only, independent of path and timestamps. */
  readonly contentHash: string;
}

export interface MarkdownFileDiff {
  added: string[];
  edited: string[];
  deleted: string[];
  renamed: { from: string; to: string }[];
}

// A null value marks a hash with multiple unmatched paths on this side.
function uniquePaths(files: readonly MarkdownFileEntry[]) {
  const paths = new Map<string, string | null>();
  for (const { path, contentHash } of files) {
    paths.set(contentHash, paths.has(contentHash) ? null : path);
  }
  return paths;
}

/**
 * Match relative paths first. Among the remaining files, infer a rename
 * only for a one-to-one content match. A copy followed by deletion looks
 * identical. Renaming and editing together generally yields delete + add.
 */
export function diffMarkdownFiles(
  previous: readonly MarkdownFileEntry[],
  current: readonly MarkdownFileEntry[],
): MarkdownFileDiff {
  const before = new Map(previous.map(file => [file.path, file.contentHash]));
  const after = new Map(current.map(file => [file.path, file.contentHash]));
  const removed = previous.filter(file => !after.has(file.path));
  const created = current.filter(file => !before.has(file.path));
  const sources = uniquePaths(removed);
  const destinations = uniquePaths(created);
  const result: MarkdownFileDiff = { added: [], edited: [], deleted: [], renamed: [] };

  for (const { path, contentHash } of current) {
    if (before.has(path) && before.get(path) !== contentHash) result.edited.push(path);
  }
  const matched = new Set<string>();
  for (const { path, contentHash } of removed) {
    const to = destinations.get(contentHash);
    if (sources.get(contentHash) === path && to != null) {
      result.renamed.push({ from: path, to });
      matched.add(to);
    } else {
      result.deleted.push(path);
    }
  }
  for (const { path } of created) {
    if (!matched.has(path)) result.added.push(path);
  }
  return result;
}
