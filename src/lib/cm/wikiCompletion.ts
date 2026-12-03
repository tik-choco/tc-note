import { autocompletion } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { canLinkTitle, wikiTitleKey } from "../wikiLinks";

const excludedNodes = new Set(["InlineCode", "FencedCode", "CodeBlock", "Link", "Image", "URL", "HTMLTag", "HTMLBlock"]);

export function wikiCompletion(titles: () => readonly string[]) {
  return autocompletion({
    override: [(context) => {
      const match = context.matchBefore(/\[\[[^\[\]|\r\n]*$/);
      if (!match) return null;
      const line = context.state.doc.lineAt(context.pos);
      const before = context.state.doc.sliceString(line.from, match.from);
      if (before.endsWith("!") || (before.match(/\\+$/)?.[0].length ?? 0) % 2) return null;
      for (let node = syntaxTree(context.state).resolveInner(match.from, 1); node; ) {
        if (excludedNodes.has(node.name)) return null;
        const parent = node.parent;
        if (!parent) break;
        node = parent;
      }
      const query = wikiTitleKey(match.text.slice(2));
      const suffix = context.state.doc.sliceString(context.pos, line.to);
      const existingTail = /^([^\[\]|]*)(\]\]|\|[^\[\]]*\]\])/.exec(suffix);
      const options = [...new Set(titles().map((title) => title.trim()))]
        .filter((title) => canLinkTitle(title) && wikiTitleKey(title).includes(query))
        .map((title) => ({
          label: title,
          apply: title + (existingTail?.[2] ?? (suffix.startsWith("|") ? "" : "]]")),
        }));
      return options.length ? {
        from: match.from + 2,
        to: context.pos + (existingTail?.[0].length ?? 0),
        options,
        filter: false,
      } : null;
    }],
  });
}
