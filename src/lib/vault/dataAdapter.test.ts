import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVault, stableStringify } from "@tik-choco/mistvault";
import { MemoryProvider, memoryStorage } from "@tik-choco/mistvault/testing";
import type { StudyEntry } from "../study/store";
import type { StoredReview } from "../score/store";

vi.mock("../mistNode", () => ({ ensureMistNode: async () => {}, currentNodeId: () => "node" }));

interface Device {
  storage: Storage;
  blobs: Map<string, Uint8Array>;
  use<T>(run: () => T): T;
  app: Awaited<ReturnType<typeof loadApp>>;
}

async function loadApp() {
  const [adapter, files, icons, folderTree, daily, score, study, revisions, state] = await Promise.all([
    import("./dataAdapter"), import("../noteFiles"), import("../noteIcons"), import("../folderTree"), import("../dailyNotes"),
    import("../score/store"), import("../study/store"), import("../dataRevisions"), import("./dataState")]);
  return { adapter: adapter.createDataVaultAdapter(), files, icons, folderTree, daily, score, study, revisions, state };
}

// Each device has its own copy of the app's modules, its own localStorage and its own mistlib.
async function createDevice(storage = memoryStorage(), blobs = new Map<string, Uint8Array>()): Promise<Device> {
  const kv = new Map<string, Uint8Array>();
  vi.resetModules();
  vi.doMock("@tik-choco/mistlib-web", () => ({
    storage_add: async (_name: string, bytes: Uint8Array) => {
      const cid = `cid-${blobs.size}`;
      blobs.set(cid, new Uint8Array(bytes));
      return cid;
    },
    storage_get: async (cid: string) => {
      const bytes = blobs.get(cid);
      if (!bytes) throw new Error("Missing blob");
      return bytes;
    },
    storage_kv_get: async (key: string) => kv.get(key),
    storage_kv_set: async (key: string, bytes: Uint8Array) => { kv.set(key, bytes); },
    storage_kv_delete: async (key: string) => { kv.delete(key); },
  }));
  vi.stubGlobal("localStorage", storage);
  return { storage, blobs, app: await loadApp(), use: run => { vi.stubGlobal("localStorage", storage); return run(); } };
}

/** What a real restore does: merge the remote checkpoint, then store the result. */
async function pull(from: Device, to: Device) {
  const sent = JSON.parse(stableStringify(await from.use(() => from.app.adapter.snapshot())));
  const { adapter } = to.app;
  const local = await to.use(() => adapter.snapshot());
  await adapter.apply(adapter.merge(local, adapter.parse(sent)));
  for (const { id } of adapter.parts.list(sent)) {
    if (await adapter.parts.has(id)) continue;
    const bytes = await from.use(() => from.app.adapter.parts.read(id));
    if (bytes) await to.use(() => adapter.parts.write(id, bytes));
  }
}

const text = async (device: Device, id: string) =>
  new TextDecoder().decode(await device.use(() => device.app.files.readFileBytes(id)));
const csv = (name: string, body: string) => new File([body], name, { type: "text/csv" });

function study(thesis: string): StudyEntry {
  return { study: { createdAt: "2026-01-01T00:00:00Z", thesis, nodes: [{ id: "n1", kind: "method", label: "L", summary: "S", pages: [1] }],
    edges: [], tree: { n1: [{ id: "p1", text: "Point", page: 1, children: [] }] }, questions: [], followUps: [] } };
}

async function review(device: Device, id: string, at: number): Promise<StoredReview> {
  const { parseReview } = await import("../score/parse");
  const { checkScoreSource, SCORE_RUBRICS } = await import("../score/score");
  const rubric = SCORE_RUBRICS.general;
  const result = parseReview(JSON.stringify({ criteria: Object.fromEntries(rubric.criteria.map(({ id }) => [id, { score: 4, confidence: 3 }])),
    questions: ["Q?"] }), rubric);
  return device.app.score && { id, at, title: "T", rubric: "general", fingerprint: "f", truncated: false, review: result,
    checks: checkScoreSource(result, "text", rubric), answers: {} };
}

let a: Device;
let b: Device;
beforeEach(async () => {
  a = await createDevice();
  b = await createDevice();
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("data vault", () => {
  it("restores files with their bytes, reviews, studies and settings on another device", async () => {
    const file = await a.use(() => a.app.files.addFile(csv("t.csv", "x,y"), "folder"));
    a.app.icons.setNoteIcon("note", "📝");
    a.app.daily.templateSettings.set({ folderId: "templates", daily: "d", weekly: null });
    a.storage.setItem("tc-note:collab-user", JSON.stringify({ name: "Dummy", color: "#22c55e" }));
    b.storage.setItem("tc-note:collab-user", JSON.stringify({ name: "Guest 123", color: "#f97316" }));
    await a.app.score.saveReview(`file:${file.id}`, await review(a, "r1", 1));
    await a.app.study.updateStudyEntry(file.id, () => study("Thesis"));

    await pull(a, b);

    expect(b.app.files.listFiles()).toMatchObject([{ id: file.id, name: "t.csv", folderId: "folder" }]);
    expect(await text(b, file.id)).toBe("x,y");
    expect(b.app.icons.getNoteIcon("note")).toBe("📝");
    expect(b.app.daily.templateSettings.get()).toEqual({ folderId: "templates", daily: "d", weekly: null });
    expect(b.storage.getItem("tc-note:collab-user")).toContain("Dummy");
    expect(b.app.score.reviewStore.get()[`file:${file.id}`][0].id).toBe("r1");
    expect(b.app.study.getStudyEntry(file.id)?.study.thesis).toBe("Thesis");
  });

  it("settles on the same state on both devices after edits on each", async () => {
    const file = await a.use(() => a.app.files.addFile(csv("a.csv", "a"), null));
    a.app.icons.setNoteIcon("removed", "📝");
    await a.app.score.saveReview("note", await review(a, "r1", 1));
    await pull(a, b);
    await b.use(async () => {
      await b.app.files.addFile(csv("b.csv", "b"), null);
      b.app.files.moveFile(file.id, "moved");
      b.app.icons.setNoteIcon("removed", null);
      await b.app.score.saveReviewAnswer("note", "r1", "ja:0", { answer: "from b", evidence: null });
    });
    await a.use(async () => {
      a.app.icons.setNoteIcon("kept", "💡");
      await a.app.score.saveReviewAnswer("note", "r1", "ja:0", { answer: "from a", evidence: null });
      await a.app.score.saveReview("note", await review(a, "r2", 2));
    });
    await pull(b, a);
    await pull(a, b);

    const [left, right] = [await a.use(() => a.app.adapter.snapshot()), await b.use(() => b.app.adapter.snapshot())];
    expect(stableStringify(left)).toBe(stableStringify(right));
    expect(left.files.map(item => item.name).sort()).toEqual(["a.csv", "b.csv"]);
    expect(left.files.find(item => item.id === file.id)?.folderId).toBe("moved");
    expect(left.reviews.note.map(item => item.id)).toEqual(["r2", "r1"]);
    expect(a.use(() => a.app.icons.getNoteIcon("removed"))).toBeUndefined();
    expect(b.use(() => b.app.icons.getNoteIcon("kept"))).toBe("💡");
  });

  it("carries a deletion over, and an undo of it", async () => {
    const file = await a.use(() => a.app.files.addFile(csv("a.csv", "a"), null));
    await a.app.score.saveReview(`file:${file.id}`, await review(a, "r1", 1));
    await a.app.study.updateStudyEntry(file.id, () => study("Thesis"));
    await pull(a, b);
    a.use(() => a.app.files.removeFile(file.id));
    await pull(a, b);
    expect(b.use(() => b.app.files.listFiles())).toEqual([]);
    expect(b.app.score.reviewStore.get()).toEqual({});
    expect(b.app.study.studyStore.get()).toEqual({});
    await pull(b, a);
    expect(a.use(() => a.app.files.listFiles())).toEqual([]);
    a.use(() => a.app.files.restoreFile(file));
    await pull(a, b);
    expect(await text(b, file.id)).toBe("a");
  });

  it("splits a file over the attachment limit and joins it again", async () => {
    const size = a.app.state.PART_SIZE + 5;
    const bytes = new Uint8Array(size).fill(7);
    bytes.set([1, 2, 3, 4, 5], size - 5);
    const file = await a.use(() => a.app.files.addFile(new File([bytes], "large.pdf", { type: "application/pdf" }), null));
    const parts = a.app.adapter.parts.list(await a.app.adapter.snapshot());
    expect(parts.map(part => part.size).sort((x, y) => x - y)).toEqual([5, size - 5]);
    await pull(a, b);
    const restored = await b.use(() => b.app.files.readFileBytes(file.id));
    expect(Buffer.compare(restored, bytes)).toBe(0);
    expect(Object.keys({ ...b.storage }).filter(key => key.includes("vault-part"))).toEqual([]);
    expect(Array.from({ length: b.storage.length }, (_, i) => b.storage.key(i)).filter(key => key?.includes("vault-part"))).toEqual([]);
  });

  it("gives a file back whose local bytes were evicted, and reuses an identical local file", async () => {
    const file = await a.use(() => a.app.files.addFile(csv("a.csv", "same"), null));
    const copy = await b.use(() => b.app.files.addFile(csv("copy.csv", "same"), null));
    await pull(a, b);
    expect(await text(b, file.id)).toBe("same");
    expect(b.blobs.size).toBe(1);

    a.blobs.clear();
    const evicted = await createDevice(a.storage, a.blobs);
    await pull(b, evicted);
    expect(await text(evicted, file.id)).toBe("same");
    expect(await text(evicted, copy.id)).toBe("same");
  });

  it("still lists a file nobody can read, without failing the save", async () => {
    const file = await a.use(() => a.app.files.addFile(csv("a.csv", "a"), null));
    a.blobs.clear();
    const snapshot = await a.app.adapter.snapshot();
    expect(snapshot.files).toMatchObject([{ id: file.id, parts: [] }]);
    expect(a.app.adapter.parts.list(snapshot)).toEqual([]);
  });

  it("refuses values it does not know instead of dropping them from the vault", () => {
    const { parseDataState, emptyDataState } = a.app.state;
    expect(() => parseDataState({ ...emptyDataState(), values: [{ id: "tc-note:future", value: "1", updatedAt: 1 }] }, 10)).toThrow();
    expect(() => parseDataState({ ...emptyDataState(), later: [] }, 10)).toThrow();
  });

  it("reports edits but not restores", async () => {
    const edited = vi.fn();
    b.app.adapter.subscribe(edited);
    const file = await a.use(() => a.app.files.addFile(csv("a.csv", "a"), null));
    a.app.icons.setNoteIcon("note", "📝");
    await pull(a, b);
    expect(edited).not.toHaveBeenCalled();
    b.use(() => b.app.files.moveFile(file.id, "x"));
    b.app.icons.setNoteIcon("note", "💡");
    await b.app.score.saveReview("note", await review(b, "r1", 1));
    await b.app.study.updateStudyEntry("f", () => study("T"));
    expect(edited).toHaveBeenCalledTimes(4);
  });

  it("reads a saved file again only when the provider has lost it", async () => {
    const provider = new MemoryProvider();
    await a.use(() => a.app.files.addFile(csv("a.csv", "a"), null));
    const read = vi.spyOn(a.app.adapter.parts, "read");
    const vault = createVault({ adapter: a.app.adapter, transport: provider, storage: a.storage });
    vault.enable();
    provider.advertise();
    await vi.waitFor(async () => { await vault.saveNow(); expect(vault.getView().savedAt).toBeGreaterThan(0); });
    expect(read).toHaveBeenCalled();

    read.mockClear();
    const { lastSeq } = vault.getView();
    a.app.icons.setNoteIcon("note", "📝");
    await vault.saveNow();
    await vault.saveNow();
    expect(vault.getView().lastSeq).toBe(lastSeq + 1);
    expect(read).not.toHaveBeenCalled();

    const heads = provider.heads.size;
    const part = [...provider.heads].find(([, head]) => head.schema === "tc-vault/part/1")!;
    provider.heads.delete(part[0]);
    a.app.icons.setNoteIcon("note", "💡");
    await vault.saveNow();
    expect(read).toHaveBeenCalled();
    expect(provider.heads.size).toBe(heads);
    vault.dispose();
  });

  it("goes through a real encrypted vault", async () => {
    const provider = new MemoryProvider();
    const file = await a.use(() => a.app.files.addFile(csv("a.csv", "through the vault"), null));
    const first = createVault({ adapter: a.app.adapter, transport: provider, storage: a.storage });
    first.enable();
    provider.advertise();
    await first.saveNow();
    await vi.waitFor(async () => { await first.saveNow(); expect(first.getView().savedAt).toBeGreaterThan(0); });
    const code = first.revealCode()!;
    first.dispose();

    b.use(() => {});
    const second = createVault({ adapter: b.app.adapter, transport: provider, storage: b.storage });
    second.importCode(code);
    second.enable();
    provider.advertise();
    await vi.waitFor(async () => expect(await text(b, file.id)).toBe("through the vault"));
    second.dispose();
  });
});
