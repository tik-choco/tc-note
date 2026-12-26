import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { diffMarkdownFiles } from "../markdownFileDiff";
import { readMarkdownFolder } from "../readMarkdownFolder";

type Directory = Parameters<typeof readMarkdownFolder>[0];

function file(name: string, content: string) {
  return { kind: "file" as const, name, getFile: async () => new Blob([content]) };
}

function folder(name: string, ...children: (Directory | ReturnType<typeof file>)[]): Directory {
  return { kind: "directory", name, async *values() { yield* children; } };
}

describe("readMarkdownFolder", () => {
  it("accepts browser handles and distinguishes same-name files by relative path", async () => {
    expectTypeOf<FileSystemDirectoryHandle>().toExtend<Directory>();
    const ignored = { ...file("note.md.bak", ""), getFile: vi.fn() };
    const files = await readMarkdownFolder(folder("root",
      folder("日本語", folder("sub", file("note.md", "# 本文\r\n"), ignored)),
      file("note.md", ""), file("other.MD", ""), file("text.markdown", "dummy"),
      file("image.png", ""), folder("empty"),
    ));
    expect(ignored.getFile).not.toHaveBeenCalled();
    expect(files.map(({ path, content }) => [path, content])).toEqual([
      ["note.md", ""], ["other.MD", ""], ["text.markdown", "dummy"],
      ["日本語/sub/note.md", "# 本文\r\n"],
    ]);
    expect(files[0].contentHash).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(files[1].contentHash).toBe(files[0].contentHash);
  });

  it("feeds successive scans directly to the four-way diff", async () => {
    const before = await readMarkdownFolder(folder("root",
      file("old.md", "dummy"), file("edit.md", "before"), file("gone.md", "gone"),
    ));
    const after = await readMarkdownFolder(folder("root",
      folder("archive", file("final.md", "dummy")), file("edit.md", "after"), file("new.md", "new"),
    ));
    expect(diffMarkdownFiles(before, after)).toEqual({
      added: ["new.md"], edited: ["edit.md"], deleted: ["gone.md"],
      renamed: [{ from: "old.md", to: "archive/final.md" }],
    });
  });

  it("rejects a partial file read before it can produce a deletion", async () => {
    const note = file("note.md", "dummy");
    const root = folder("root", file("first.md", ""), folder("sub", note));
    const previous = await readMarkdownFolder(root);
    const failure = new Error("dummy read failure");
    vi.spyOn(note, "getFile").mockRejectedValueOnce(failure);
    const compare = vi.fn(current => diffMarkdownFiles(previous, current));
    await expect(readMarkdownFolder(root).then(compare)).rejects.toBe(failure);
    expect(compare).not.toHaveBeenCalled();
    expect(compare(await readMarkdownFolder(root))).toEqual({
      added: [], edited: [], deleted: [], renamed: [],
    });
  });

  it("distinguishes failed enumeration from an empty folder", async () => {
    const failure = new Error("dummy enumeration failure");
    const sub: Directory = {
      ...folder("sub"),
      async *values() { yield file("first.md", ""); throw failure; },
    };
    await expect(readMarkdownFolder(folder("root", sub))).rejects.toBe(failure);
    await expect(readMarkdownFolder(folder("root"))).resolves.toEqual([]);
  });
});
