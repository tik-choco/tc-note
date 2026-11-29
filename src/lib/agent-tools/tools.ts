import { listNotes, loadNote, saveNote, type NoteMeta } from "../mistlib";
import { notifyNoteChange } from "../noteChanges";
import { schedulePublishNoteDocIndex } from "../noteDocExport";
import { newId } from "../util";
import { BASELINE_KEY } from "../vault/metadata";

export type NoteToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: object;
  isError?: boolean;
};

export type NoteTool = {
  name: string;
  definition: {
    title: string;
    description: string;
    inputSchema: object;
    annotations: { readOnlyHint?: boolean; destructiveHint?: boolean };
  };
  handler: (args: unknown, ctx: { signal: AbortSignal }) => Promise<NoteToolResult>;
};

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_BODY_CHARS = 50_000;
const creating = new Set<string>();

function result(data: object): NoteToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

function failure(text: string): NoteToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function objectArgs(args: unknown, keys: string[]): Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args) ||
      (Object.getPrototypeOf(args) !== Object.prototype && Object.getPrototypeOf(args) !== null) ||
      Object.keys(args).some(key => !keys.includes(key))) {
    throw new Error("Invalid arguments: expected an object with only the documented properties.");
  }
  return args as Record<string, unknown>;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  if (!Object.hasOwn(args, key)) return undefined;
  if (typeof args[key] !== "string") throw new Error(`Invalid ${key}: expected a string.`);
  return args[key];
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = optionalString(args, key);
  if (!value?.trim()) throw new Error(`Invalid ${key}: expected a non-empty string.`);
  return value;
}

function notesReady(): NoteMeta[] {
  // listNotes intentionally maps unavailable or malformed storage to an empty
  // list for the UI. Distinguish those cases before serving or writing data.
  // A new initialized notebook legitimately has no index yet.
  try {
    let expectedLength = 0;
    const raw = localStorage.getItem("tc-note:index");
    if (raw === null) {
      if (localStorage.getItem(BASELINE_KEY) === null) throw new Error();
    } else {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.some(note =>
        !note || typeof note.id !== "string" || typeof note.title !== "string")) throw new Error();
      expectedLength = parsed.length;
    }
    const notes = listNotes();
    if (!Array.isArray(notes) || notes.length !== expectedLength) throw new Error();
    return notes;
  } catch {
    throw new Error("Note data is not loaded or is unavailable.");
  }
}

function metadata(note: NoteMeta) {
  // The note index has folders and favorites, not a separate tag model.
  return {
    id: note.id, title: note.title, updatedAt: note.updatedAt,
    folderId: note.folderId, favorite: note.favorite, preview: note.preview ?? "",
  };
}

function autoTitle(markdown: string): string {
  // Match the editor's automatic title on first save.
  const first = markdown.split("\n").map(line => line.trim()).find(Boolean);
  return first?.replace(/^#{1,6}\s+/, "").replace(/[*_`]/g, "").slice(0, 80) || "Untitled";
}

function handler(run: (args: unknown, signal: AbortSignal) => object | Promise<object>): NoteTool["handler"] {
  return async (args, { signal }) => {
    try {
      signal.throwIfAborted();
      return result(await run(args, signal));
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
  };
}

export const noteTools: NoteTool[] = [
  {
    name: "list",
    definition: {
      title: "List notes",
      description: "List notes by most recently updated, optionally filtering the title and preview (case-insensitive). Use nextCursor to request the next page.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT },
          cursor: { type: "string", minLength: 1, description: "The nextCursor from the previous page for the same query." },
          query: { type: "string", description: "Search the note title and preview." },
        },
      },
      annotations: { readOnlyHint: true },
    },
    handler: handler(args => {
      const input = objectArgs(args, ["limit", "cursor", "query"]);
      const limit = Object.hasOwn(input, "limit") ? input.limit : DEFAULT_LIMIT;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        throw new Error(`Invalid limit: expected an integer between 1 and ${MAX_LIMIT}.`);
      }
      const cursor = optionalString(input, "cursor");
      if (cursor === "") throw new Error("Invalid cursor: expected a non-empty string.");
      const query = optionalString(input, "query")?.trim().toLowerCase() ?? "";
      const notes = notesReady()
        .filter(note => !query || note.title.toLowerCase().includes(query) || (note.preview ?? "").toLowerCase().includes(query))
        .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const start = cursor === undefined ? 0 : notes.findIndex(note => note.id === cursor) + 1;
      if (cursor !== undefined && start === 0) throw new Error("Invalid or stale cursor.");
      const page = notes.slice(start, start + limit);
      return { notes: page.map(metadata), nextCursor: start + page.length < notes.length ? page.at(-1)!.id : null };
    }),
  },
  {
    name: "get",
    definition: {
      title: "Get note",
      description: `Read a note's Markdown by ID. The body is capped at ${MAX_BODY_CHARS} characters; truncated indicates whether content was omitted.`,
      inputSchema: {
        type: "object", additionalProperties: false, required: ["id"],
        properties: { id: { type: "string", minLength: 1 } },
      },
      annotations: { readOnlyHint: true },
    },
    handler: handler(async (args, signal) => {
      const id = requiredString(objectArgs(args, ["id"]), "id");
      const note = notesReady().find(item => item.id === id);
      if (!note) throw new Error("Note not found.");
      if (!note.cid) throw new Error("Note body is not loaded.");
      const markdown = await loadNote(id);
      signal.throwIfAborted();
      // Do not split a surrogate pair at the truncation boundary.
      const end = /[\uD800-\uDBFF]/.test(markdown[MAX_BODY_CHARS - 1] ?? "") ? MAX_BODY_CHARS - 1 : MAX_BODY_CHARS;
      return { ...metadata(note), markdown: markdown.length > MAX_BODY_CHARS ? markdown.slice(0, end) : markdown, truncated: markdown.length > MAX_BODY_CHARS };
    }),
  },
  {
    name: "create",
    definition: {
      title: "Create note",
      description: "Create a new unfiled Markdown note with a fresh ID. Never modifies an existing note. The title is derived from the body when omitted or blank.",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["markdown"],
        properties: {
          title: { type: "string" },
          markdown: { type: "string", minLength: 1, description: "Non-blank Markdown body of the new note." },
        },
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    handler: handler(async (args, signal) => {
      const input = objectArgs(args, ["title", "markdown"]);
      const markdown = requiredString(input, "markdown");
      const requestedTitle = optionalString(input, "title");
      const title = requestedTitle?.trim() ? requestedTitle : autoTitle(markdown);
      const notes = notesReady();
      const id = newId();
      if (creating.has(id) || notes.some(note => note.id === id)) throw new Error("Could not allocate a new note ID.");
      signal.throwIfAborted();
      creating.add(id);
      try {
        const saved = await saveNote(id, title, markdown);
        // The editor ignores its own local notifications. Publish the completed
        // data change through the existing incoming-change path for other writers.
        notifyNoteChange("vault");
        schedulePublishNoteDocIndex();
        return { note: metadata(saved) };
      } finally {
        creating.delete(id);
      }
    }),
  },
];
