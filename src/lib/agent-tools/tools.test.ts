import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpServer, toolResult, type ToolDefinition } from "@tik-choco/mistlib-mcp/mcp";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_add: vi.fn(async (name: string, bytes: Uint8Array) => {
    const cid = name + ":" + blobs.size;
    blobs.set(cid, bytes);
    return cid;
  }),
  storage_get: vi.fn(async (cid: string) => {
    const bytes = blobs.get(cid);
    if (!bytes) throw new Error("Body unavailable");
    return bytes;
  }),
}));
vi.mock("../mistNode", () => ({ ensureMistNode: vi.fn(async () => ({})) }));
vi.mock("../noteDocExport", () => ({ schedulePublishNoteDocIndex: vi.fn() }));

import { noteTools } from "./tools";
import { listNotes, loadNote, saveNote } from "../mistlib";
import { listVersions } from "../noteHistory";
import { subscribeNoteChanges } from "../noteChanges";
import { schedulePublishNoteDocIndex } from "../noteDocExport";
import { initializeMetadata } from "../vault/metadata";

const call = (name: string, args: unknown, signal = new AbortController().signal) =>
  noteTools.find(tool => tool.name === name)!.handler(args, { signal });

beforeEach(() => {
  const entries = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  });
  blobs.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("note tools", () => {
  it("registers every tool with the SDK schema validator", () => {
    const server = new McpServer({
      namespace: "tc-note",
      transport: { send() {}, onMessage: () => () => {} },
      confirm: () => false,
    });
    try {
      for (const tool of noteTools) {
        expect(() => server.registerTool(tool.name, tool.definition as ToolDefinition,
          async (args, ctx) => toolResult(await tool.handler(args, ctx)))).not.toThrow();
      }
      expect(server.catalog()).toHaveLength(noteTools.length);
    } finally {
      server.dispose();
    }
  });

  it("lists a fresh initialized notebook", async () => {
    initializeMetadata();
    expect((await call("list", {})).structuredContent).toEqual({ notes: [], nextCursor: null });
  });

  it("filters without loading the bodies and pages through ordered results", async () => {
    await saveNote("a", "Apple", "Fruit");
    await saveNote("b", "Banana", "fruit");
    await saveNote("c", "Carrot", "Vegetable");
    const first = await call("list", { query: "FRUIT", limit: 1 });
    expect(first.structuredContent).toMatchObject({
      notes: [{ id: expect.any(String), title: expect.any(String), updatedAt: expect.any(Number), folderId: null, favorite: false }],
      nextCursor: expect.any(String),
    });
    const { notes, nextCursor } = first.structuredContent as { notes: { id: string }[]; nextCursor: string };
    const second = await call("list", { query: "FRUIT", limit: 1, cursor: nextCursor });
    expect(second.structuredContent).toMatchObject({ notes: [{ id: notes[0].id === "a" ? "b" : "a" }], nextCursor: null });
    expect((await call("list", { query: "APPLE" })).structuredContent).toMatchObject({ notes: [{ id: "a" }] });
  });

  it("gets markdown and truncates large bodies", async () => {
    await saveNote("short", "Short", "# Hello");
    await saveNote("long", "Long", "x".repeat(49_999) + "😀" + "more");
    expect((await call("get", { id: "short" })).structuredContent).toMatchObject({ markdown: "# Hello", truncated: false });
    expect((await call("get", { id: "long" })).structuredContent).toMatchObject({ markdown: "x".repeat(49_999), truncated: true });
    expect(await call("get", { id: "missing" })).toMatchObject({ isError: true });
    blobs.clear();
    expect(await call("get", { id: "short" })).toMatchObject({ isError: true });
  });

  it("creates new notes through save, history, and change notification without overwriting", async () => {
    // Pin the clock so the note's timestamp and its history entry match;
    // otherwise a millisecond tick between them rebases the note later.
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    await saveNote("old", "Same title", "Original");
    now.mockRestore();
    const old = listNotes().find(note => note.id === "old");
    const changes = vi.fn();
    const unsubscribe = subscribeNoteChanges(changes);
    try {
      const created = await call("create", { title: "Same title", markdown: "New body" });
      expect(created.isError).toBeUndefined();
      const { note } = created.structuredContent as { note: { id: string; title: string } };
      expect(note.id).not.toBe("old");
      expect(note.title).toBe("Same title");
      expect(await loadNote(note.id)).toBe("New body");
      expect(await loadNote("old")).toBe("Original");
      expect(listNotes().find(item => item.id === "old")).toEqual(old);
      expect(listVersions(note.id)).toHaveLength(1);
      expect(changes).toHaveBeenCalledWith({ origin: "local", external: false });
      expect(changes).toHaveBeenCalledWith({ origin: "vault", external: false });
      expect(schedulePublishNoteDocIndex).toHaveBeenCalled();
      expect((await call("create", { markdown: "# Auto title" })).structuredContent).toMatchObject({ note: { title: "Auto title" } });
      expect(await call("create", { id: "old", markdown: "Overwrite attempt" })).toMatchObject({ isError: true });
      vi.spyOn(crypto, "randomUUID").mockReturnValue("old" as ReturnType<Crypto["randomUUID"]>);
      expect(await call("create", { markdown: "Collision" })).toMatchObject({ isError: true });
      expect(await loadNote("old")).toBe("Original");
    } finally {
      unsubscribe();
    }
  });

  it.each([
    ["list", null], ["list", []], ["list", { limit: 0 }], ["list", { limit: 101 }],
    ["list", { limit: 1.5 }], ["list", { cursor: 1 }], ["list", { cursor: "unknown" }],
    ["list", { query: 3 }], ["list", { extra: true }],
    ["get", {}], ["get", { id: " " }], ["get", { id: 1 }], ["get", { id: "a", extra: true }],
    ["create", {}], ["create", { title: 2, markdown: "x" }],
    ["create", { markdown: "" }], ["create", { markdown: " " }], ["create", { markdown: "x", id: "a" }],
  ])("rejects invalid %s arguments (%j)", async (name, args) => {
    initializeMetadata();
    expect(await call(name as string, args)).toMatchObject({ isError: true });
  });

  it.each(["list", "get", "create"])("returns errors for unavailable note data: %s", async name => {
    const args = name === "list" ? {} : name === "get" ? { id: "a" } : { markdown: "New" };
    expect(await call(name, args)).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringContaining("not loaded") }] });
    localStorage.setItem("tc-note:index", "invalid json");
    expect(await call(name, args)).toMatchObject({ isError: true });
  });

  it("does not create if the signal is already aborted", async () => {
    initializeMetadata();
    const controller = new AbortController();
    controller.abort();
    expect(await call("create", { markdown: "New" }, controller.signal)).toMatchObject({ isError: true });
    expect(listNotes()).toEqual([]);
  });
});
