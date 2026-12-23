import { describe, expect, it } from "vitest";
import { buildFileTree, canDropInFolder, flattenFileTree, MAX_INDENT } from "../fileTree";
import { createStoreZip, safeDownloadName } from "../downloadFiles";
import type { Folder, NoteMeta } from "../mistlib";
import type { NoteFile } from "../noteFiles";

const folder = (id: string, parentId: string | null = null, name = id): Folder => ({ id, name, parentId });
const note = (id: string, folderId: string | null = null, updatedAt = 0, preview = ""): NoteMeta =>
  ({ id, title: id, folderId, updatedAt, cid: null, favorite: false, preview });
const file = (id: string, folderId: string | null = null, createdAt = 0): NoteFile =>
  ({ id, name: id, folderId, createdAt, type: "application/pdf", cid: "", size: 0 });
const noShares = new Map<string, string>();

describe("file tree", () => {
  it("sorts folders by name and mixes notes and files in newest-first order", () => {
    const tree = buildFileTree(
      [note("first", null, 10), note("nested", "z", 30), note("latest", null, 70)],
      [folder("z", null, "Archive"), folder("a", null, "Books")],
      [file("middle.pdf", null, 40)],
      noShares,
    );
    const rows = flattenFileTree(tree, null, new Set(["z"]), "");
    expect(rows.map(({ node, level, position, siblingCount }) => [node.key, level, position, siblingCount])).toEqual([
      ["folder:z", 1, 1, 5],
      ["note:nested", 2, 1, 1],
      ["folder:a", 1, 2, 5],
      ["note:latest", 1, 3, 5],
      ["file:middle.pdf", 1, 4, 5],
      ["note:first", 1, 5, 5],
    ]);
    expect(flattenFileTree(tree, "z", new Set(), "").map(row => row.node.name)).toEqual(["nested"]);
  });

  it("places missing parents and every folder in a cycle at the root", () => {
    const tree = buildFileTree(
      [note("orphan note", "missing")],
      [folder("child", "cycle-2"), folder("cycle-1", "cycle-2"), folder("cycle-2", "cycle-1"),
        folder("self", "self"), folder("orphan", "missing")],
      [file("orphan.pdf", "missing")],
      noShares,
    );
    const rows = flattenFileTree(tree, null, new Set(tree.folders.keys()), "");
    expect(rows.filter(row => row.level === 1).map(row => row.node.name)).toEqual([
      "cycle-1", "cycle-2", "orphan", "self", "orphan note", "orphan.pdf",
    ]);
    expect(rows.find(row => row.node.name === "child")?.node.parentId).toBe("cycle-2");
    expect(tree.folders.get("cycle-2")?.folder.parentId).toBe("cycle-1");
  });

  it("puts a directly shared page at its folder's position in the hierarchy", () => {
    const tree = buildFileTree(
      [note("page", "wrapper"), note("inherited", "shared")],
      [{ ...folder("shared"), shared: true }, { ...folder("wrapper", "shared"), shared: true }],
      [file("scan.pdf", "wrapper")],
      new Map([["wrapper", "page"]]),
    );
    expect(flattenFileTree(tree, "shared", new Set(), "").map(({ node }) => node.key)).toEqual([
      "note:inherited", "note:page", "file:scan.pdf",
    ]);
    expect(tree.notes.get("page")).toMatchObject({ parentId: "shared", sharedFolderId: "wrapper", ref: "page" });
    expect(tree.notes.get("inherited")?.sharedFolderId).toBeNull();
    expect(tree.folders.has("wrapper")).toBe(false);
    expect(canDropInFolder(tree, "wrapper")).toBe(false);
  });

  it("retains semantic depth and finds collapsed matches across the whole tree", () => {
    const ids = Array.from({ length: 9 }, (_, i) => `nested-${i}`);
    const tree = buildFileTree([note("inside", ids[8], 2, "This discusses PEERSIM")],
      ids.map((id, i) => folder(id, ids[i - 1] ?? null)),
      [file("PeerSim.pdf")], noShares);
    const rows = flattenFileTree(tree, null, new Set(ids), "");
    expect(rows.find(row => row.node.name === "inside")?.level).toBeGreaterThan(MAX_INDENT + 1);
    expect(flattenFileTree(tree, ids[0], new Set(), "  PeErSiM ").map(row => [row.node.key, row.level])).toEqual([
      ["note:inside", 1], ["file:PeerSim.pdf", 1],
    ]);
    expect(flattenFileTree(tree, ids[0], new Set(), "").map(row => row.node.name)).toEqual([ids[1]]);
  });

  it("rejects missing targets, the moving folder itself and descendants of any moving folder", () => {
    const tree = buildFileTree([], [
      folder("a"), folder("b", "a"), folder("c", "b"), folder("elsewhere"),
      folder("x", "y"), folder("y", "x"),
    ], [], noShares);
    expect(canDropInFolder(tree, null, ["a"])).toBe(true);
    expect(canDropInFolder(tree, "elsewhere", ["a"])).toBe(true);
    expect(canDropInFolder(tree, "c", ["elsewhere", "a"])).toBe(false);
    expect(canDropInFolder(tree, "a", ["a"])).toBe(false);
    expect(canDropInFolder(tree, "missing")).toBe(false);
    expect(canDropInFolder(tree, "x", ["y"])).toBe(false);
    expect(canDropInFolder(tree, "x", ["a"])).toBe(true);
  });
});

describe("store ZIP", () => {
  it("writes UTF-8 paths, matching local and central headers, and the CRC of raw bytes", () => {
    const data = new TextEncoder().encode("123456789");
    const zip = createStoreZip([
      { name: "研究", children: [
        { name: "unsafe/名前.md", data },
        { name: "unsafe:名前.MD", data },
        { name: "empty", children: [] },
      ] },
      { name: "研究", children: [{ name: "../見本.md", data }] },
    ]);
    const view = new DataView(zip.buffer);
    const u16 = (at: number) => view.getUint16(at, true);
    const u32 = (at: number) => view.getUint32(at, true);
    const end = zip.length - 22;
    const start = u32(end + 16);
    const names: string[] = [];
    expect(u32(end)).toBe(0x06054b50);
    expect(u16(end + 10)).toBe(6);
    expect(u32(end + 12)).toBe(end - start);
    for (let central = start; central < end;) {
      const nameSize = u16(central + 28);
      const local = u32(central + 42);
      const bytes = zip.subarray(central + 46, central + 46 + nameSize);
      const name = new TextDecoder().decode(bytes);
      names.push(name);
      expect(u32(central)).toBe(0x02014b50);
      expect(u32(local)).toBe(0x04034b50);
      expect(u16(central + 8)).toBe(1 << 11);
      expect(u16(local + 6)).toBe(1 << 11);
      expect(u16(central + 10)).toBe(0);
      expect(u16(local + 8)).toBe(0);
      expect(zip.subarray(local + 30, local + 30 + nameSize)).toEqual(bytes);
      if (name.endsWith("/")) {
        expect(u32(central + 38)).toBe(0x10);
        expect(u32(local + 18)).toBe(0);
      } else {
        expect(u32(local + 14)).toBe(0xcbf43926);
        expect(u32(central + 16)).toBe(0xcbf43926);
        expect(u32(local + 18)).toBe(data.length);
        expect(u32(central + 24)).toBe(data.length);
        expect(zip.subarray(local + 30 + nameSize, local + 30 + nameSize + data.length)).toEqual(data);
      }
      central += 46 + nameSize;
    }
    expect(names).toEqual(["研究/", "研究/unsafe_名前.md", "研究/unsafe_名前 (2).MD", "研究/empty/", "研究 (2)/", "研究 (2)/.._見本.md"]);
  });

  it("handles empty archives and filesystem special names", () => {
    expect(createStoreZip([])).toHaveLength(22);
    expect(safeDownloadName("..")).toBe("_");
    expect(safeDownloadName("CON.txt")).toBe("_CON.txt");
    expect(safeDownloadName("file. ")).toBe("file");
    expect(safeDownloadName("a\\b:c")).toBe("a_b_c");
  });
});
