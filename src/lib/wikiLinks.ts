import { GFM, parser, type MarkdownConfig } from "@lezer/markdown";
import type { TokenizerAndRendererExtension } from "marked";

const wikiLinkPattern = /^\[\[([^\[\]|\r\n]+)(?:\|([^\[\]\r\n]+))?\]\]/;

export function readWikiLink(source: string) {
  const match = wikiLinkPattern.exec(source);
  const target = match?.[1].trim();
  if (!match || !target) return null;
  return { raw: match[0], target, label: match[2]?.trim() || target };
}

export const wikiLinkMarkdown: MarkdownConfig = {
  defineNodes: ["WikiLink"],
  parseInline: [{
    name: "WikiLink",
    before: "Link",
    parse(context, next, pos) {
      if (next !== 91 || context.char(pos + 1) !== 91 || context.char(pos - 1) === 33 || context.hasOpenLink) return -1;
      const link = readWikiLink(context.slice(pos, context.end));
      return link ? context.addElement(context.elt("WikiLink", pos, pos + link.raw.length)) : -1;
    },
  }],
};

const wikiParser = parser.configure([GFM, wikiLinkMarkdown]);

export function extractWikiLinks(markdown: string) {
  const links: { from: number; to: number; target: string }[] = [];
  wikiParser.parse(markdown).iterate({
    enter(node) {
      if (node.name !== "WikiLink") return;
      const link = readWikiLink(markdown.slice(node.from, node.to));
      if (link) links.push({ from: node.from, to: node.to, target: link.target });
    },
  });
  return links;
}

function escapeHtml(value: string) {
  const replacements: Record<string, string> = {
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  };
  return value.replace(/[&<>"']/g, (char) => replacements[char]);
}

export const wikiLinkRendering: TokenizerAndRendererExtension = {
  name: "wikiLink",
  level: "inline",
  start(source) {
    const index = source.indexOf("[[");
    if (index >= 0) return source[index - 1] === "!" ? index - 1 : index;
  },
  tokenizer(source) {
    if (this.lexer.state.inLink) return;
    // Consume the reserved embed syntax literally until embeds are supported.
    const embed = source.startsWith("![[");
    const link = readWikiLink(embed ? source.slice(1) : source);
    if (link) return { ...link, type: "wikiLink", raw: embed ? "!" + link.raw : link.raw, embed };
  },
  renderer(token) {
    if (token.embed) return escapeHtml(token.raw);
    return `<button type="button" class="wiki-link" data-wiki-target="${escapeHtml(token.target)}">${escapeHtml(token.label)}</button>`;
  },
};

export function wikiTitleKey(title: string) {
  return title.trim().normalize("NFC").toLowerCase();
}

export function canLinkTitle(title: string) {
  return title.trim().length > 0 && !/[\[\]|\r\n]/.test(title);
}

type TitledNote = { id: string; title: string };

export function resolveWikiLink<T extends TitledNote>(notes: readonly T[], target: string): T | undefined {
  const key = wikiTitleKey(target);
  // Prefer an exact spelling and use a stable order for duplicate titles.
  return notes.filter((note) => wikiTitleKey(note.title) === key).sort((a, b) =>
    Number(b.title.trim() === target) - Number(a.title.trim() === target) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )[0];
}

export function rewriteWikiLinks(markdown: string, oldTitle: string, newTitle: string): string {
  if (!canLinkTitle(newTitle)) return markdown;
  const key = wikiTitleKey(oldTitle);
  const replacements: string[] = [];
  let end = 0;
  for (const { from, to, target } of extractWikiLinks(markdown)) {
    if (wikiTitleKey(target) !== key) continue;
    const raw = markdown.slice(from, to);
    const separator = raw.indexOf("|");
    replacements.push(markdown.slice(end, from), "[[", newTitle.trim(),
      separator < 0 ? "]]" : raw.slice(separator));
    end = to;
  }
  return end === 0 ? markdown : replacements.join("") + markdown.slice(end);
}

export function indexBacklinks<T extends TitledNote>(
  notes: readonly T[],
  sources: readonly { id: string; targets: readonly string[] }[],
) {
  const byTitle = new Map<string, T[]>();
  const backlinks = new Map<string, string[]>();
  for (const note of notes) {
    const key = wikiTitleKey(note.title);
    const matches = byTitle.get(key) ?? [];
    matches.push(note);
    byTitle.set(key, matches);
  }
  for (const source of sources) {
    const destinations = new Set<string>();
    for (const target of source.targets) {
      const note = resolveWikiLink(byTitle.get(wikiTitleKey(target)) ?? [], target);
      if (note && note.id !== source.id) destinations.add(note.id);
    }
    for (const id of destinations) {
      const links = backlinks.get(id) ?? [];
      links.push(source.id);
      backlinks.set(id, links);
    }
  }
  return backlinks;
}

export function canRewriteTitle(notes: readonly TitledNote[], id: string, oldTitle: string, newTitle: string) {
  return oldTitle.trim() !== newTitle.trim() && canLinkTitle(newTitle) &&
    !notes.some((note) => note.id !== id &&
      [wikiTitleKey(oldTitle), wikiTitleKey(newTitle)].includes(wikiTitleKey(note.title)));
}
