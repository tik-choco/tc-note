import { describe, expect, it } from "vitest";
import { resolveFolderLink, resolveFolderWikiLink } from "../markdownFolderLinks";

const files = ["a/note.md", "b/note.md", "b/日本 語.markdown", "top.md"]
  .map(path => ({ path, content: "", contentHash: "" }));

describe("Markdown folder links", () => {
  it.each([
    ["Top", "top.md"], ["b/note", "b/note.md"], ["note", "a/note.md"],
    ["日本 語#見出し", "b/日本 語.markdown"], ["top.md", "top.md"], ["none", undefined], ["#見出し", undefined],
  ])("resolves [[%s]]", (target, path) => {
    expect(resolveFolderWikiLink(files, target)?.path).toBe(path);
  });

  it.each([
    ["note.md", "b/note.md"], ["../top.md#x", "top.md"], ["./%E6%97%A5%E6%9C%AC%20%E8%AA%9E.markdown", "b/日本 語.markdown"],
    ["/a/note.md", "a/note.md"], ["../../top.md", undefined], ["%", undefined], ["none.md", undefined],
  ])("resolves the relative link %s", (href, path) => {
    expect(resolveFolderLink(files, "b/other.md", href)?.path).toBe(path);
  });
});
