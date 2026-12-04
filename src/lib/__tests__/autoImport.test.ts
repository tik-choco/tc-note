import { describe, it, expect, beforeEach, vi } from "vitest";
import type { NoteMeta } from "../mistlib";
import type { PdfViewerDocumentPart } from "../importDocument";

// autoImport.ts only needs mistlib's note/folder-creation surface, mistNode's
// readiness gate, importDocument's fine-grained pdf-part listing + change
// notification, so mock those directly, matching importDocument.test.ts's
// style of mocking ../mistlib rather than the underlying wasm store.
const { saveNote, setNoteFolder, listFolders, createFolder } = vi.hoisted(() => ({
  saveNote: vi.fn(),
  setNoteFolder: vi.fn(),
  listFolders: vi.fn(),
  createFolder: vi.fn(),
}));
vi.mock("../mistlib", () => ({ saveNote, setNoteFolder, listFolders, createFolder }));

const { ensureMistNode } = vi.hoisted(() => ({ ensureMistNode: vi.fn() }));
vi.mock("../mistNode", () => ({ ensureMistNode }));

const { listPdfViewerDocumentParts, subscribePdfViewerDocumentsChanged } = vi.hoisted(() => ({
  listPdfViewerDocumentParts: vi.fn(),
  subscribePdfViewerDocumentsChanged: vi.fn(),
}));
vi.mock("../importDocument", () => ({ listPdfViewerDocumentParts, subscribePdfViewerDocumentsChanged }));

import { startAutoImport } from "../autoImport";

const STORE_KEY = "tc-note-auto-imported-v1";

// This project's vitest setup runs in plain Node without jsdom, and Node's
// experimental global `localStorage` isn't a full Storage implementation
// (no clear()/removeItem()) — so stand in a minimal in-memory version, same
// as importDocument.test.ts / onboarding.test.ts.
function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
}

// autoImport.ts's scan chain is pure async/await (no internal timers), so a
// single macrotask tick reliably drains every microtask the scan queued,
// however deep the await chain — Node fully empties the microtask queue
// (including microtasks scheduled while draining it) before running any
// queued timer callback.
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makePdfPart(key: string, overrides: Partial<PdfViewerDocumentPart> = {}): PdfViewerDocumentPart {
  return {
    key,
    pdfName: overrides.pdfName ?? key,
    title: overrides.title ?? key,
    content: overrides.content ?? "content",
  };
}

function makeNoteMeta(id: string): NoteMeta {
  return { id, title: id, cid: `cid-${id}`, updatedAt: Date.now(), favorite: false, preview: id, folderId: null };
}

function readStore(): { v: number; keys: string[] } {
  return JSON.parse(localStorage.getItem(STORE_KEY) ?? '{"v":1,"keys":[]}');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("localStorage", createMemoryStorage());

  ensureMistNode.mockResolvedValue(undefined);
  listPdfViewerDocumentParts.mockReturnValue([]);
  subscribePdfViewerDocumentsChanged.mockReturnValue(vi.fn());
  listFolders.mockReturnValue([]);
  createFolder.mockImplementation((name: string) => ({ id: `folder:${name}`, name, parentId: null }));
  saveNote.mockImplementation(async (id: string, title: string) => ({ ...makeNoteMeta(id), title }));
});

describe("idempotency store: parse / cap / malformed tolerance", () => {
  it("treats missing/malformed store JSON as empty and starts importing fresh", async () => {
    localStorage.setItem(STORE_KEY, "{not json");
    listPdfViewerDocumentParts.mockReturnValue([makePdfPart("pdf:a:content")]);

    const stop = startAutoImport(vi.fn());
    await flush();
    stop();

    expect(saveNote).toHaveBeenCalledTimes(1);
    expect(readStore().keys).toEqual(["pdf:a:content"]);
  });

  it("treats a non-object or array-shaped store as empty", async () => {
    localStorage.setItem(STORE_KEY, JSON.stringify(["not", "an", "object"]));
    listPdfViewerDocumentParts.mockReturnValue([makePdfPart("pdf:a:content")]);

    const stop = startAutoImport(vi.fn());
    await flush();
    stop();

    expect(saveNote).toHaveBeenCalledTimes(1);
  });

  it("treats a store whose keys aren't all strings as empty", async () => {
    localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, keys: ["ok", 42, null] }));
    listPdfViewerDocumentParts.mockReturnValue([makePdfPart("pdf:a:content")]);

    const stop = startAutoImport(vi.fn());
    await flush();
    stop();

    expect(saveNote).toHaveBeenCalledTimes(1);
  });

  it("caps the persisted store at the most recent 2000 keys, dropping the oldest first", async () => {
    const initialKeys = Array.from({ length: 2000 }, (_, i) => `old-key-${i}`);
    localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, keys: initialKeys }));
    listPdfViewerDocumentParts.mockReturnValue([makePdfPart("pdf:new:content")]);

    const stop = startAutoImport(vi.fn());
    await flush();
    stop();

    const stored = readStore();
    expect(stored.keys).toHaveLength(2000);
    expect(stored.keys).toContain("pdf:new:content");
    expect(stored.keys).not.toContain("old-key-0");
    expect(stored.keys).toContain("old-key-1");
  });
});

describe("scanning and importing", () => {
  it("imports PDF parts, filing them into the PDF folder and recording their keys", async () => {
    listPdfViewerDocumentParts.mockReturnValue([
      makePdfPart("pdf:report.pdf:content", { title: "report.pdf", content: "本文" }),
      makePdfPart("pdf:report.pdf:summary", { title: "report.pdf (要約)", content: "要約" }),
    ]);

    const onImported = vi.fn();
    const stop = startAutoImport(onImported);
    await flush();
    stop();

    expect(saveNote).toHaveBeenCalledTimes(2);
    expect(saveNote).toHaveBeenCalledWith(expect.any(String), "report.pdf", "本文");
    expect(saveNote).toHaveBeenCalledWith(expect.any(String), "report.pdf (要約)", "要約");

    expect(createFolder).toHaveBeenCalledWith("PDF資料");
    expect(setNoteFolder).toHaveBeenCalledWith(expect.any(String), "folder:PDF資料");

    expect(onImported).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenCalledWith(2);

    expect(readStore().keys).toEqual(["pdf:report.pdf:content", "pdf:report.pdf:summary"]);
  });

  it("does not re-import items already recorded by a previous scan (idempotent re-scan)", async () => {
    listPdfViewerDocumentParts.mockReturnValue([makePdfPart("pdf:a:content")]);

    const onImported = vi.fn();
    const stop = startAutoImport(onImported);
    await flush();
    expect(saveNote).toHaveBeenCalledTimes(1);

    const onChanged = subscribePdfViewerDocumentsChanged.mock.calls[0][0] as () => void;
    onChanged();
    await flush();

    expect(saveNote).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenCalledTimes(1);
    stop();
  });

  it("does not resurrect a pdf part whose resulting note was deleted", async () => {
    localStorage.setItem(STORE_KEY, JSON.stringify({ v: 1, keys: ["pdf:a:content"] }));
    listPdfViewerDocumentParts.mockReturnValue([makePdfPart("pdf:a:content")]);

    const onImported = vi.fn();
    const stop = startAutoImport(onImported);
    await flush();
    stop();

    expect(saveNote).not.toHaveBeenCalled();
    expect(onImported).not.toHaveBeenCalled();
  });

  it("continues importing remaining items when one item's creation throws", async () => {
    listPdfViewerDocumentParts.mockReturnValue([
      makePdfPart("pdf:bad:content", { title: "bad-one" }),
      makePdfPart("pdf:good:content", { title: "good-one" }),
    ]);
    saveNote.mockImplementation(async (id: string, title: string) => {
      if (title === "bad-one") throw new Error("boom");
      return makeNoteMeta(id);
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const onImported = vi.fn();
    const stop = startAutoImport(onImported);
    await flush();
    stop();

    expect(onImported).toHaveBeenCalledWith(1);
    expect(readStore().keys).toEqual(["pdf:good:content"]); // failed item's key is not recorded, so it can retry
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("calls onImported with the created count only when it is greater than 0", async () => {
    const onImported = vi.fn();
    let stop = startAutoImport(onImported);
    await flush();
    expect(onImported).not.toHaveBeenCalled();
    stop();

    listPdfViewerDocumentParts.mockReturnValue([makePdfPart("pdf:b:content"), makePdfPart("pdf:b:summary")]);
    onImported.mockClear();
    stop = startAutoImport(onImported);
    await flush();
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenCalledWith(2);
    stop();
  });
});

describe("triggers and concurrency", () => {
  it("ignores translation history on launch and on storage updates", async () => {
    const window = new EventTarget();
    vi.stubGlobal("window", window);
    const key = "tc-translate-history-v1";
    localStorage.setItem(key, JSON.stringify([{ id: "translation", sourceText: "hello" }]));
    const stop = startAutoImport(vi.fn());
    await flush();

    window.dispatchEvent(Object.assign(new Event("storage"), { key }));
    await flush();
    stop();
    vi.unstubAllGlobals();
    expect(ensureMistNode).toHaveBeenCalledTimes(1);
    expect(saveNote).not.toHaveBeenCalled();
  });

  it("queues exactly one re-scan when triggers fire while a scan is in flight", async () => {
    listPdfViewerDocumentParts.mockReturnValue([makePdfPart("pdf:slow:content")]);
    let resolveSave: () => void = () => {};
    saveNote.mockImplementation(
      () =>
        new Promise<NoteMeta>((resolve) => {
          resolveSave = () => resolve(makeNoteMeta("slow"));
        }),
    );

    const stop = startAutoImport(vi.fn());
    // Give the initial scan a chance to reach (and block on) saveNote.
    await Promise.resolve();
    await Promise.resolve();

    const onChanged = subscribePdfViewerDocumentsChanged.mock.calls[0][0] as () => void;
    onChanged();
    onChanged();
    onChanged();

    expect(ensureMistNode).toHaveBeenCalledTimes(1); // still just the in-flight scan

    resolveSave();
    await flush();

    // Exactly one coalesced re-scan should have run after the first finished.
    expect(ensureMistNode).toHaveBeenCalledTimes(2);
    expect(saveNote).toHaveBeenCalledTimes(1); // the part was already recorded by scan 1

    stop();
  });

  it("stop() unsubscribes triggers and prevents any further scan from starting", async () => {
    const stop = startAutoImport(vi.fn());
    await flush();
    const callsAfterInitial = ensureMistNode.mock.calls.length;

    stop();

    const onChanged = subscribePdfViewerDocumentsChanged.mock.calls[0][0] as () => void;
    onChanged();
    await flush();

    expect(ensureMistNode).toHaveBeenCalledTimes(callsAfterInitial);
  });
});
