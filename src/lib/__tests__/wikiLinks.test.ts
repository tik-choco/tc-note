import { describe, expect, it } from "vitest";
import { Marked } from "marked";
import {
  canRewriteTitle, extractWikiLinks, indexBacklinks, resolveWikiLink, rewriteWikiLinks, wikiLinkRendering,
} from "../wikiLinks";

describe("wiki links", () => {
  it("indexes links in prose and preserves source offsets in nested Markdown blocks", () => {
    const markdown = "See [[Start]] and **[[計画|plan]]**.\n\n> - [[Decision]]\n>   then [[Recap]]";
    const links = extractWikiLinks(markdown);
    expect(links.map(({ target }) => target)).toEqual(["Start", "計画", "Decision", "Recap"]);
    expect(links.map(({ from, to }) => markdown.slice(from, to))).toEqual([
      "[[Start]]", "[[計画|plan]]", "[[Decision]]", "[[Recap]]",
    ]);
  });

  it("keeps Markdown code, ordinary links, escapes and reserved embeds unchanged", () => {
    const markdown = [
      "\\[[Old]] and `[[Old]]` and ![[Old]]",
      "[Web](https://example.com/[[Old]])",
      "",
      "```md",
      "[[Old]]",
      "```",
      "",
      "[[Old]] and [[ old |custom text]]",
    ].join("\n");
    expect(extractWikiLinks(markdown)).toHaveLength(2);
    expect(rewriteWikiLinks(markdown, "Old", "New")).toBe(
      markdown.replace("[[Old]] and [[ old |custom text]]", "[[New]] and [[New|custom text]]"),
    );
  });

  it("escapes rendered labels and attributes and handles aliases", () => {
    const marked = new Marked({ extensions: [wikiLinkRendering] });
    const html = marked.parse('[[A" & B|<svg onload="x">]] and `[[A]]` and ![[A]]', { async: false });
    expect(html).toContain('data-wiki-target="A&quot; &amp; B"');
    expect(html).toContain('&lt;svg onload=&quot;x&quot;&gt;');
    expect(html).toContain("<code>[[A]]</code>");
    expect(html).toContain("![[A]]");
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  it("resolves normalized titles consistently and deduplicates backlinks", () => {
    const notes = [{ id: "1", title: "Café" }, { id: "2", title: "Source" }];
    const sources = [
      { id: "1", targets: ["Café"] },
      { id: "2", targets: ["CAFE\u0301", " Café ", "Missing"] },
    ];
    expect(resolveWikiLink(notes, "CAFE\u0301")?.id).toBe("1");
    expect([...indexBacklinks(notes, sources)]).toEqual([["1", ["2"]]]);
    expect(canRewriteTitle(notes, "1", "Café", "Source")).toBe(false);
    expect(canRewriteTitle([...notes, { id: "3", title: "CAFÉ" }], "1", "Café", "New")).toBe(false);
    expect(canRewriteTitle(notes, "1", "Café", "New")).toBe(true);
  });
});
