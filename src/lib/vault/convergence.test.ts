import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VNode } from "preact";

const blobs = vi.hoisted(() => ({ values: new Map<string, Uint8Array>(), serial: 0 }));
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_add: vi.fn(async (_name: string, bytes: Uint8Array) => {
    const cid = `cid-${++blobs.serial}`;
    blobs.values.set(cid, new Uint8Array(bytes));
    return cid;
  }),
  storage_get: vi.fn(async (cid: string) => {
    const bytes = blobs.values.get(cid);
    if (!bytes) throw new Error("Missing local blob");
    return bytes;
  }),
}));
vi.mock("../mistNode", () => ({
  ensureMistNode: vi.fn(async () => ({})),
  currentNodeId: vi.fn(() => "node"),
  createSharedMistNode: vi.fn(() => { throw new Error("Unexpected network activation"); }),
}));
vi.mock("preact/hooks", () => ({
  useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, vi.fn()],
  useRef: (initial: unknown) => ({ current: initial }),
  useEffect: vi.fn(),
}));
vi.mock("../../hooks/useAppSettings", () => ({
  useAppSettings: () => ({ language: "en", resolvedTheme: "light", setLanguage: vi.fn() }),
  useT: () => (key: string) => key,
}));
vi.mock("../onboarding", () => ({ requestOnboarding: vi.fn() }));
vi.mock("../noteBackup", () => ({
  applyBackup: vi.fn(), buildBackup: vi.fn(), parseBackup: vi.fn(),
}));

class MemoryStorage implements Storage {
  values = new Map<string, string>();
  quota = Infinity;
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) { return this.values.get(key) ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  usage() { return [...this.values].reduce((sum, [key, value]) => sum + key.length + value.length, 0); }
  setItem(key: string, value: string) {
    const prior = this.values.has(key) ? key.length + this.values.get(key)!.length : 0;
    if (this.usage() - prior + key.length + String(value).length > this.quota) {
      throw new DOMException("localStorage quota exceeded", "QuotaExceededError");
    }
    this.values.set(key, String(value));
  }
}

let storage: MemoryStorage;
let controller: { dispose(): void } | undefined;

beforeEach(() => {
  storage = new MemoryStorage();
  vi.stubGlobal("localStorage", storage);
  const location = { href: "https://example.test/tc-note/?note=n#tc-vault=tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa" };
  const history = { state: { noteId: "n" }, replaceState: vi.fn((_s, _t, url) => { location.href = String(url); }) };
  vi.stubGlobal("window", Object.assign(new EventTarget(), { location, history }));
  blobs.values.clear();
  blobs.serial = 0;
});

afterEach(() => {
  controller?.dispose();
  controller = undefined;
  vi.unstubAllGlobals();
  vi.resetModules();
});

function nodes(value: unknown): VNode<any>[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (value === null || typeof value !== "object" || !("props" in value)) return [];
  const node = value as VNode<any>;
  return [node, ...nodes(node.props.children)];
}

describe("fresh-device vault links", () => {
  let AppSettingsPanel: typeof import("../../components/AppSettingsPanel").AppSettingsPanel;
  let vault: typeof import("./index").vault;
  let link: typeof import("./link");

  // The first settings import can be slow when the full suite transforms files concurrently.
  beforeEach(async () => {
    ({ AppSettingsPanel } = await import("../../components/AppSettingsPanel"));
    ({ vault } = await import("./index"));
    controller = vault;
    link = await import("./link");
  }, 30_000);

  it("starts restoring after the user confirms a device link on a fresh device", () => {
    expect(vault.getView().mode).toBe("off");
    expect(link.hasPendingVaultLink()).toBe(true);
    expect(window.location.href).toBe("https://example.test/tc-note/?note=n");
    const tree = AppSettingsPanel({ onClose: vi.fn(), showToast: vi.fn() });
    const confirm = nodes(tree).find((node) => node.type === "button" && node.props.children === "Confirm import");
    expect(confirm, "actual app confirmation control").toBeDefined();
    confirm!.props.onClick();
    expect(link.hasPendingVaultLink()).toBe(false);
    expect(vault.revealCode()).toBe("tcv1-aaaaaaaaaaaaaaaaaaaaaaaaaa");
    // The shared panel enables automatic mode after confirmation. The app's
    // separate device-link confirmation must provide the same behavior.
    expect(vault.getView().mode).toBe("auto");
  });
});

describe("vault convergence regressions", () => {
  it("can delete an existing note to free quota while the vault is off", async () => {
    const { deleteNote, listNotes } = await import("../mistlib");
    const { createVaultAdapter } = await import("./adapter");
    storage.setItem("tc-vault:settings-v1", JSON.stringify({ v: 1, mode: "off", code: "", room: "", rev: 0 }));
    storage.setItem("tc-note:index", JSON.stringify([{ id: "n", title: "Existing note", cid: "old-cid",
      updatedAt: Date.now() - 1000, favorite: false, folderId: null, preview: "body" }]));
    storage.setItem("tc-note:folders", JSON.stringify([{ id: "f", name: "Existing folder", parentId: null }]));
    // Model a full same-origin store at first launch after upgrading. Removing
    // the note frees considerably more space than its deletion marker needs.
    storage.setItem("sibling-app:data", "x".repeat(10000));
    storage.quota = storage.usage();
    createVaultAdapter();
    expect(listNotes()).toHaveLength(1);
    expect(() => deleteNote("n")).not.toThrow();
    expect(listNotes()).toEqual([]);
  });

  it("checkpoints a note containing six supported 4 MiB embedded files", async () => {
    const { saveNote, loadNote } = await import("../mistlib");
    const { createVaultAdapter } = await import("./adapter");
    const adapter = createVaultAdapter();
    // fileToMarkdown accepts each of these files; the editor permits multiple
    // drops into one note. The URLs should be extracted before applying the
    // limit intended for checkpoint text.
    const url = "data:application/octet-stream;base64," + btoa("\0".repeat(4 * 1024 * 1024));
    const markdown = Array.from({ length: 6 }, (_, i) => `[file-${i}.bin](${url})`).join("\n\n");
    await saveNote("files", "Attachments", markdown);
    expect((await loadNote("files")).length).toBe(markdown.length);
    await saveNote("other", "Unrelated edit", "This should also reach the vault.");
    // Rejecting this snapshot prevents every note in the app from saving,
    // even though the deduplicated part is only about 5.6 MiB.
    const checkpoint = await adapter.snapshot();
    expect(checkpoint.notes.map((note) => note.id).sort()).toEqual(["files", "other"]);
    expect(checkpoint.notes.find((note) => note.id === "other")!.markdown).toBe("This should also reach the vault.");
    expect(adapter.parts!.list(checkpoint)).toHaveLength(1);
    expect(JSON.stringify(checkpoint).length).toBeLessThan(8 * 1024 * 1024);
  });
});

describe("disabled vault persistence", () => {
  it("keeps storage and networking idle until a device link is confirmed", async () => {
    const node = await import("../mistNode");
    vi.mocked(node.ensureMistNode).mockClear();
    vi.mocked(node.createSharedMistNode).mockClear();
    await import("../../components/AppSettingsPanel");
    const { vault } = await import("./index");
    const link = await import("./link");
    controller = vault;
    await Promise.resolve();
    expect(vault.getView().mode).toBe("off");
    expect(link.hasPendingVaultLink()).toBe(true);
    expect(vault.revealCode()).toBeNull();
    expect(node.ensureMistNode).not.toHaveBeenCalled();
    expect(node.createSharedMistNode).not.toHaveBeenCalled();
    expect(blobs.values.size).toBe(0);
  });

  it("rolls back a legacy deletion when its tombstone cannot be written", async () => {
    const { deleteNote } = await import("../mistlib");
    storage.setItem("tc-note:index", JSON.stringify([{ id: "n", title: "Existing note", cid: "cid",
      updatedAt: Date.now(), favorite: false, folderId: null, preview: "body" }]));
    storage.setItem("tc-note:folders", JSON.stringify([{ id: "f", name: "Legacy folder", parentId: null }]));
    storage.setItem("tc-note:history", JSON.stringify({ n: [{ cid: "cid", at: Date.now(), chars: 4 }] }));
    const before = new Map(storage.values);
    storage.quota = storage.usage();
    const put = storage.setItem.bind(storage);
    const writes: string[] = [];
    storage.setItem = (key, value) => {
      writes.push(key);
      if (key === "tc-note:vault-tombstones-v1") throw new DOMException("Quota exceeded", "QuotaExceededError");
      put(key, value);
    };
    expect(() => deleteNote("n")).toThrow("Quota exceeded");
    expect(writes).toEqual(["tc-note:index", "tc-note:vault-tombstones-v1", "tc-note:index"]);
    expect(storage.values).toEqual(before);
  });

  it("keeps a deletion newer than legacy history without requiring migration", async () => {
    const { deleteNote, listNotes } = await import("../mistlib");
    const latest = Date.now() + 1000;
    storage.setItem("tc-note:index", JSON.stringify([{ id: "n", title: "Existing note", cid: "cid",
      updatedAt: latest - 2000, favorite: false, folderId: null, preview: "body" }]));
    storage.setItem("tc-note:history", JSON.stringify({ n: [{ cid: "cid", at: latest, chars: 4 }] }));
    deleteNote("n");
    expect(listNotes()).toEqual([]);
    expect(JSON.parse(storage.getItem("tc-note:vault-tombstones-v1")!).notes.n).toBeGreaterThan(latest);
    expect(storage.getItem("tc-note:vault-baseline-v1")).toBeNull();
  });
});
