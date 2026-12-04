import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Folder, NoteMeta } from "../mistlib";

const { storage_get, ensureMistNode, listFolders, createFolder, listNotes, saveNote, setNoteFolder } = vi.hoisted(() => ({
  storage_get: vi.fn(),
  ensureMistNode: vi.fn(),
  listFolders: vi.fn(),
  createFolder: vi.fn(),
  listNotes: vi.fn(),
  saveNote: vi.fn(),
  setNoteFolder: vi.fn(),
}));

vi.mock("@tik-choco/mistlib-web", () => ({ storage_get }));
vi.mock("../mistNode", () => ({ ensureMistNode }));
vi.mock("../mistlib", () => ({ listFolders, createFolder, listNotes, saveNote, setNoteFolder }));

import { isMeetingInboxNote, parseMeetingInboxItems, startMeetingInbox } from "../meetingInbox";

const inboxKey = "tc-shared-meeting-note-inbox-v1";
const importedKey = "tc-note-meeting-inbox-imported-v1";
const createdAt = new Date(2026, 11, 4, 12).getTime();
const sentAt = new Date(createdAt + 1000).toISOString();
const item = {
  id: "m1:export",
  meetingId: "m1",
  title: "架空の企画会議",
  createdAt,
  sentAt,
  format: "markdown",
  cid: "",
  text: "## 決定事項\n\n- 木曜日に公開する",
  sections: ["decisions"],
};

describe("parseMeetingInboxItems", () => {
  it("accepts inline and CID items, discards malformed items, and keeps the first valid item per ID", () => {
    const cidItem = { ...item, id: "m2:export", createdAt: new Date(createdAt).toISOString(), cid: "minutes-cid" };
    expect(parseMeetingInboxItems({ items: [
      null, "bad", {}, { ...item, title: "" }, { ...item, format: "html" }, { ...item, sentAt: "invalid" },
      { ...item, meetingId: null }, { ...item, sections: "bad" }, { ...item, cid: "", text: "" },
      item, { ...item, text: "duplicated item" }, { ...cidItem, text: undefined },
    ] })).toEqual([item, { ...cidItem, text: "" }]);
    expect(parseMeetingInboxItems(undefined)).toEqual([]);
    expect(parseMeetingInboxItems({ items: {} })).toEqual([]);
  });
});

describe("meeting inbox", () => {
  const notes = new Map<string, NoteMeta>();
  const folders: Folder[] = [];
  let stop: (() => void) | undefined;
  const onImported = vi.fn();

  function writeInbox(items: unknown[]) {
    localStorage.setItem(inboxKey, JSON.stringify({ cid: "", meta: { items }, updatedAt: sentAt, from: "tc-meeting" }));
  }

  function storageUpdate() {
    window.dispatchEvent(Object.assign(new Event("storage"), { key: inboxKey }));
  }

  function settle() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    vi.stubGlobal("window", new EventTarget());
    notes.clear();
    folders.length = 0;
    listNotes.mockImplementation(() => [...notes.values()]);
    listFolders.mockImplementation(() => [...folders]);
    createFolder.mockImplementation((name: string) => {
      const folder = { id: "local-folder", name, parentId: null, shared: false };
      folders.push(folder);
      return folder;
    });
    saveNote.mockImplementation(async (id: string, title: string) => {
      const note = { id, title, cid: "saved", updatedAt: 1, favorite: false, preview: "", folderId: null };
      notes.set(id, note);
      return note;
    });
    setNoteFolder.mockImplementation((id: string, folderId: string) => {
      const note = notes.get(id);
      if (note) notes.set(id, { ...note, folderId });
      return [...notes.values()];
    });
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reads the initial record, imports both body sources and files them in a private folder", async () => {
    const cidItem = { ...item, id: "m2:export", cid: "minutes-cid", text: "ignore this when a CID is present" };
    const cidMarkdown = "# Meeting\n\nCID の本文";
    storage_get.mockResolvedValue(new TextEncoder().encode(cidMarkdown));
    folders.push({ id: "shared-folder", name: "会議の議事録", parentId: null, shared: true });
    writeInbox([item, cidItem, item]);

    stop = startMeetingInbox(onImported);
    storageUpdate();
    await settle();

    expect(saveNote).toHaveBeenCalledTimes(2);
    expect(saveNote).toHaveBeenCalledWith("tc-meeting:m1:export", "架空の企画会議 (2026-12-04)", item.text);
    expect(saveNote).toHaveBeenCalledWith("tc-meeting:m2:export", "架空の企画会議 (2026-12-04)", cidMarkdown);
    expect(storage_get).toHaveBeenCalledExactlyOnceWith("minutes-cid");
    expect(ensureMistNode).toHaveBeenCalledTimes(1);
    expect(createFolder).toHaveBeenCalledExactlyOnceWith("会議の議事録");
    expect(onImported).toHaveBeenCalledExactlyOnceWith([...notes.values()]);
    expect([...notes.values()].every((note) => note.folderId === "local-folder" && isMeetingInboxNote(note.id))).toBe(true);
    expect(JSON.parse(localStorage.getItem(importedKey)!)).toEqual([item.id, cidItem.id]);
  });

  it("imports a newly published record over the shared BroadcastChannel", async () => {
    stop = startMeetingInbox(onImported);
    writeInbox([item]);
    const publisher = new BroadcastChannel("tc-shared-bus-v1");
    try {
      publisher.postMessage({ v: 1, type: "updated", topic: "meeting-note-inbox", cid: "", from: "tc-meeting", updatedAt: sentAt });
      await vi.waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
    } finally {
      publisher.close();
    }
  });

  it("retries a failed CID on focus and imports other items immediately", async () => {
    const cidItem = { ...item, id: "m2:export", cid: "late" };
    writeInbox([cidItem, item]);
    storage_get.mockRejectedValueOnce(new Error("temporarily unavailable"))
      .mockResolvedValueOnce(new TextEncoder().encode("Available now"));
    stop = startMeetingInbox(onImported);
    await settle();
    expect(JSON.parse(localStorage.getItem(importedKey)!)).toEqual([item.id]);
    expect(saveNote).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(saveNote).toHaveBeenCalledWith("tc-meeting:m2:export", expect.any(String), "Available now");
    expect(JSON.parse(localStorage.getItem(importedKey)!)).toEqual([item.id, cidItem.id]);
  });

  it("resumes a failed folder move without saving the note again", async () => {
    setNoteFolder.mockImplementationOnce(() => { throw new Error("Temporary write error"); });
    writeInbox([item]);
    stop = startMeetingInbox(onImported);
    await settle();
    expect(localStorage.getItem(importedKey)).toBeNull();
    expect(onImported).not.toHaveBeenCalled();

    storageUpdate();
    await settle();
    expect(saveNote).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenCalledExactlyOnceWith([...notes.values()]);
    expect(JSON.parse(localStorage.getItem(importedKey)!)).toEqual([item.id]);
  });

  it("remembers imports across mounts, including deleted notes, and caps stored IDs", async () => {
    const previous = Array.from({ length: 1000 }, (_, index) => `previous-${index}`);
    localStorage.setItem(importedKey, JSON.stringify(previous));
    writeInbox([item, { ...item, id: previous[999] }]);
    stop = startMeetingInbox(onImported);
    await settle();
    expect(JSON.parse(localStorage.getItem(importedKey)!)).toEqual([...previous.slice(1), item.id]);

    stop();
    notes.clear();
    stop = startMeetingInbox(onImported);
    await settle();
    expect(saveNote).toHaveBeenCalledTimes(1);
  });
});
