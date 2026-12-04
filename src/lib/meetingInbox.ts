import { storage_get } from "@tik-choco/mistlib-web";
import { createFolder, listFolders, listNotes, saveNote, setNoteFolder, type NoteMeta } from "./mistlib";
import { ensureMistNode } from "./mistNode";
import { readShared, subscribeShared, type SharedRecord } from "./sharedBus";

export const meetingInboxTopic = "meeting-note-inbox";

const importedIdsKey = "tc-note-meeting-inbox-imported-v1";
const maxImportedIds = 1000;
const folderName = "会議の議事録";
const noteIdPrefix = "tc-meeting:";

interface MeetingInboxItem {
  id: string;
  meetingId: string;
  title: string;
  createdAt: string | number;
  sentAt: string | number;
  format: "markdown";
  cid: string;
  text: string;
  sections: object;
}

function isDate(value: unknown): value is string | number {
  return (typeof value === "string" || typeof value === "number") && Number.isFinite(new Date(value).getTime());
}

export function parseMeetingInboxItems(meta: SharedRecord["meta"] | undefined): MeetingInboxItem[] {
  if (!Array.isArray(meta?.items)) return [];
  const items = new Map<string, MeetingInboxItem>();
  for (const raw of meta.items) {
    if (!raw || typeof raw !== "object") continue;
    const { id, meetingId, title, createdAt, sentAt, format, cid, text, sections } = raw as Record<string, unknown>;
    if (
      typeof id !== "string" || !id.trim() ||
      typeof meetingId !== "string" || !meetingId.trim() ||
      typeof title !== "string" || !title.trim() ||
      !isDate(createdAt) || !isDate(sentAt) || format !== "markdown" ||
      typeof cid !== "string" || (text !== undefined && typeof text !== "string") ||
      (!cid.trim() && (typeof text !== "string" || !text.trim())) ||
      !sections || typeof sections !== "object" || items.has(id)
    ) continue;
    items.set(id, {
      id, meetingId, title: title.trim(), createdAt, sentAt, format, cid: cid.trim(),
      text: typeof text === "string" ? text : "",
      sections,
    });
  }
  return [...items.values()];
}

export function isMeetingInboxNote(id: string): boolean {
  return id.startsWith(noteIdPrefix);
}

function loadImportedIds(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(importedIdsKey) ?? "[]");
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(-maxImportedIds) : []);
  } catch {
    return new Set();
  }
}

function recordImport(imported: Set<string>, id: string): void {
  imported.add(id);
  try {
    localStorage.setItem(importedIdsKey, JSON.stringify([...imported].slice(-maxImportedIds)));
  } catch (error) {
    console.warn("meeting-note-inbox: failed to persist imported ids", error);
  }
}

function noteTitle(item: MeetingInboxItem): string {
  const date = new Date(item.createdAt);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${item.title} (${date.getFullYear()}-${month}-${day})`;
}

async function meetingMarkdown(item: MeetingInboxItem): Promise<string> {
  if (!item.cid) return item.text;
  await ensureMistNode();
  return new TextDecoder().decode(await storage_get(item.cid));
}

async function importMeetings(items: MeetingInboxItem[]): Promise<NoteMeta[]> {
  const imported = loadImportedIds();
  const created: NoteMeta[] = [];
  const notes = new Map(listNotes().map((note) => [note.id, note]));
  for (const item of items) {
    if (imported.has(item.id)) continue;
    const id = noteIdPrefix + item.id;
    try {
      // A previous attempt may have saved the body before the folder move failed.
      let note = notes.get(id);
      if (!note) {
        const markdown = await meetingMarkdown(item);
        if (!markdown.trim()) continue;
        note = await saveNote(id, noteTitle(item), markdown);
      }
      if (note.folderId === null) {
        const folder = listFolders().find((entry) =>
          entry.parentId === null && entry.name === folderName && !entry.shared
        ) ?? createFolder(folderName);
        const filed = setNoteFolder(note.id, folder.id).find((entry) => entry.id === note.id);
        if (filed) created.push(filed);
      }
      recordImport(imported, item.id);
    } catch (error) {
      // The next focus, publication, or launch can retry this item.
      console.warn("meeting-note-inbox: import failed", error);
    }
  }
  return created;
}

/** Reads pending meetings on launch and retries on bus updates or window focus. */
export function startMeetingInbox(onImported: (notes: NoteMeta[]) => void): () => void {
  let stopped = false;
  let pending = Promise.resolve();

  function enqueue(record: SharedRecord): void {
    const items = parseMeetingInboxItems(record.meta)
      .sort((a, b) => new Date(a.sentAt).getTime() - new Date(b.sentAt).getTime());
    if (!items.length) return;
    pending = pending.then(async () => {
      if (stopped) return;
      // Serialize browser tabs as well as repeated notifications in this tab.
      const run = () => stopped ? Promise.resolve([]) : importMeetings(items);
      const created = navigator.locks ? await navigator.locks.request(importedIdsKey, run) : await run();
      if (!stopped && created.length) onImported(created);
    }).catch((error) => {
      console.warn("meeting-note-inbox: scan failed", error);
    });
  }

  function scan() {
    const record = readShared(meetingInboxTopic);
    if (record) enqueue(record);
  }

  const unsubscribe = subscribeShared(meetingInboxTopic, enqueue);
  window.addEventListener("focus", scan);
  scan();
  return () => {
    stopped = true;
    unsubscribe();
    window.removeEventListener("focus", scan);
  };
}
