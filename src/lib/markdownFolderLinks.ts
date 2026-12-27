import type { MarkdownFile } from "./readMarkdownFolder";
import { wikiTitleKey } from "./wikiLinks";

const withoutExtension = (path: string) => path.replace(/\.(md|markdown)$/i, "");
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Resolves [[Note]], [[folder/Note]] and [[Note#Heading]] by file name, as Obsidian does. */
export function resolveFolderWikiLink(files: readonly MarkdownFile[], target: string): MarkdownFile | undefined {
  const key = wikiTitleKey(withoutExtension(target.split("#")[0].trim()));
  if (!key) return undefined;
  return files.find(file => wikiTitleKey(withoutExtension(file.path)) === key)
    ?? files.find(file => wikiTitleKey(withoutExtension(baseName(file.path))) === key);
}

/** Resolves a relative Markdown link such as ../other.md from the file it is written in. */
export function resolveFolderLink(files: readonly MarkdownFile[], from: string, href: string): MarkdownFile | undefined {
  let path: string;
  try {
    path = decodeURIComponent(href.split(/[?#]/)[0]);
  } catch {
    return undefined;
  }
  const parts = path.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (part === "..") {
      if (!parts.length) return undefined;
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  return files.find(file => file.path === parts.join("/"));
}
