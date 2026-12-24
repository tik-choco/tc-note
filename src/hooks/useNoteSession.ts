import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { listNotes, loadNote, saveNote, setNoteFolder, type NoteMeta } from "../lib/mistlib";
import { schedulePublishNoteDocIndex } from "../lib/noteDocExport";
import { splitBlocks } from "../lib/blocks";
import { periodicKind } from "../lib/dailyNotes";
import { newId } from "../lib/util";
import { canRewriteTitle, resolveWikiLink, rewriteWikiLinks } from "../lib/wikiLinks";
import { subscribeNoteChanges } from "../lib/noteChanges";

const AUTOSAVE_DELAY_MS = 800;
const SAVED_INDICATOR_MS = 2000;
const TITLE_MAX_LEN = 80;
const LINK_UPDATE_WAIT_MS = 1000;

// Last link update of each note, so that quick successive renames apply in order.
const linkUpdates = new Map<string, Promise<void>>();

function updateLinks(id: string, oldTitle: string, newTitle: string): Promise<void> {
  const update = (linkUpdates.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const note = listNotes().find((item) => item.id === id);
    if (!note) return;
    const body = await loadNote(id);
    const rewritten = rewriteWikiLinks(body, oldTitle, newTitle);
    if (rewritten !== body) await saveNote(id, note.title, rewritten, note);
  });
  linkUpdates.set(id, update);
  const forget = () => { if (linkUpdates.get(id) === update) linkUpdates.delete(id); };
  update.then(forget, forget);
  return update;
}

/** A listed note whose body could not be loaded. */
export interface NoteLoadFailureInfo {
  id: string;
  title: string;
  detail: string;
}

/** Whether the title merely repeats the first line, and so should follow it.
 * Daily and weekly notes are found by their date, which must stay put. */
function isAutoTitle(id: string, title: string, markdown: string): boolean {
  return title === "" || title === "Untitled" || (periodicKind(id) === null && title === titleFromContent(markdown));
}

function titleFromContent(markdown: string): string {
  const firstLine = markdown
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "");
  if (!firstLine) return "Untitled";
  const stripped = firstLine.replace(/^#{1,6}\s+/, "").replace(/[*_`]/g, "");
  return stripped.slice(0, TITLE_MAX_LEN) || "Untitled";
}

// Owns the "currently open note" editing session: which note is active, its
// title/content/block state, and autosave. Notes list ownership stays with
// the caller since folders/favorites also mutate it.
export function useNoteSession(notes: NoteMeta[], setNotes: (n: NoteMeta[]) => void, onLinkUpdateFailed?: () => void) {
  const [activeId, updateActiveId] = useState<string>(() => newId());
  // Empty title = "auto" — the sidebar name is derived from the first content
  // line at save time, and the editor shows the "Untitled" placeholder.
  const [title, updateTitle] = useState("");
  const [content, updateContent] = useState("");
  const [blocksSnapshot, setBlocksSnapshot] = useState<string[]>([""]);
  const [activeBlockIndex, setActiveBlockIndex] = useState<number | null>(null);
  // Internal tag, not display text — "", "saving", "loading", "saved", or
  // "save-error:<detail>"/"load-error:<detail>". EditorToolbar maps this to a
  // translated string at render time.
  const [status, setStatus] = useState<string>("");
  const [loadFailure, setLoadFailure] = useState<NoteLoadFailureInfo | null>(null);
  const [hasSaved, setHasSaved] = useState(false);
  const saveQueue = useRef(Promise.resolve(true));
  const navigation = useRef(0);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const savedRef = useRef<{ id: string; title: string; content: string }>({
    id: activeId,
    title: "",
    content: "",
  });
  const saveTimerRef = useRef<number | undefined>(undefined);
  const savedIndicatorTimerRef = useRef<number | undefined>(undefined);
  // A note created "inside a folder" (a folder's + button) isn't persisted
  // until it has a title or body. Apply its destination on the first save.
  const pendingFolderRef = useRef<{ id: string; folderId: string } | null>(null);
  const currentRef = useRef({ activeId, title, content, notes });
  currentRef.current = { activeId, title, content, notes };
  const refreshRef = useRef(0);

  const setActiveId = useCallback((id: string) => {
    currentRef.current.activeId = id;
    updateActiveId(id);
  }, [updateActiveId]);
  const setTitle = useCallback((value: Parameters<typeof updateTitle>[0]) => {
    const next = typeof value === "function" ? value(currentRef.current.title) : value;
    currentRef.current.title = next;
    updateTitle(next);
  }, [updateTitle]);
  const setContent = useCallback((value: Parameters<typeof updateContent>[0]) => {
    const next = typeof value === "function" ? value(currentRef.current.content) : value;
    currentRef.current.content = next;
    updateContent(next);
  }, [updateContent]);

  useEffect(() => subscribeNoteChanges((change) => {
    const ownTab = change.origin === "local" && !change.external;
    const current = currentRef.current;
    const saved = savedRef.current;
    if (saved.id !== current.activeId || saved.title !== current.title || saved.content !== current.content) return;
    const meta = listNotes().find((note) => note.id === current.activeId);
    const refresh = ++refreshRef.current;
    if (!meta) {
      // A deletion in this tab is followed up by whoever asked for it.
      if (ownTab) return;
      if (!current.notes.some((note) => note.id === current.activeId)) return;
      const id = newId();
      window.clearTimeout(saveTimerRef.current);
      pendingFolderRef.current = null;
      savedRef.current = { id, title: "", content: "" };
      setActiveId(id);
      setTitle("");
      setContent("");
      setBlocksSnapshot([""]);
      setActiveBlockIndex(null);
      setStatus("");
      return;
    }
    void loadNote(meta.id).then((markdown) => {
      const latest = currentRef.current;
      const savedNow = savedRef.current;
      const stored = listNotes().find((note) => note.id === meta.id);
      if (refresh !== refreshRef.current || latest.activeId !== meta.id ||
          savedNow.id !== latest.activeId || savedNow.title !== latest.title || savedNow.content !== latest.content ||
          !stored || stored.cid !== meta.cid || stored.updatedAt !== meta.updatedAt) return;
      const storedTitle = meta.title ?? "";
      const auto = isAutoTitle(meta.id, storedTitle, markdown);
      const nextTitle = auto ? "" : storedTitle;
      if (nextTitle === latest.title && markdown === latest.content) return;
      window.clearTimeout(saveTimerRef.current);
      savedRef.current = { id: meta.id, title: nextTitle, content: markdown };
      setTitle(nextTitle);
      setContent(markdown);
      setBlocksSnapshot(splitBlocks(markdown));
      setActiveBlockIndex(null);
      setStatus("");
    }).catch((error) => console.warn("note refresh failed", error));
  }), []);

  function flushSave(id: string) {
    const next = saveQueue.current.then(() => saveCurrent(id));
    saveQueue.current = next;
    return next;
  }

  function retrySave() {
    window.clearTimeout(saveTimerRef.current);
    void flushSave(currentRef.current.activeId);
  }

  async function saveCurrent(id: string): Promise<boolean> {
    const { activeId: currentId, title: t, content: c } = currentRef.current;
    if (currentId !== id) return true;
    const saved = savedRef.current;
    if (saved.id === id && saved.title === t && saved.content === c) return true;
    // The user never named the note — fall back to the note's own first
    // line so the sidebar shows something meaningful instead of a pile of
    // indistinguishable "Untitled" entries.
    const effectiveTitle = t.trim() === "" ? titleFromContent(c) : t;
    try {
      const index = listNotes();
      const previous = index.find((note) => note.id === id);
      if (!previous && !c.trim() && !t.trim()) return true;
      setStatus("saving");
      const rename = previous && canRewriteTitle(index, id, previous.title, effectiveTitle);
      const markdown = rename ? rewriteWikiLinks(c, previous.title, effectiveTitle) : c;
      await saveNote(id, effectiveTitle, markdown);
      if (rename) {
        const current = currentRef.current;
        const updated = rewriteWikiLinks(current.content, previous.title, effectiveTitle);
        if (current.activeId === id && updated !== current.content) {
          setContent(updated);
          setBlocksSnapshot(splitBlocks(updated));
        }
        const updates = Promise.allSettled(index.filter((note) => note.id !== id)
          .map((note) => updateLinks(note.id, previous.title, effectiveTitle)))
          .then((results) => {
            if (results.some((result) => result.status === "rejected")) onLinkUpdateFailed?.();
            setNotes(listNotes());
          });
        // While peers are connected, a body missing on this device is awaited
        // from them, possibly forever. Every save and note switch queues behind
        // this one, so the rest of the updates finish in the background.
        await Promise.race([updates, new Promise((resolve) => setTimeout(resolve, LINK_UPDATE_WAIT_MS))]);
      }
      // Land the note in its intended folder on its first save (see
      // pendingFolderRef) before we read the list back, so it appears filed.
      const pending = pendingFolderRef.current;
      if (pending && pending.id === id) {
        setNoteFolder(id, pending.folderId);
        pendingFolderRef.current = null;
      }
      savedRef.current = { id, title: t, content: markdown };
      setNotes(listNotes());
      // Mirrors this note into tc-storage's view of the world (see
      // lib/noteDocExport.ts) — best-effort and debounced, so it never
      // delays or interferes with the save itself.
      schedulePublishNoteDocIndex();
      setHasSaved(true);
      setStatus("saved");
      // Auto-dismiss the "saved" indicator so it doesn't linger as visual noise.
      window.clearTimeout(savedIndicatorTimerRef.current);
      savedIndicatorTimerRef.current = window.setTimeout(() => {
        setStatus((prev) => (prev === "saved" ? "" : prev));
      }, SAVED_INDICATOR_MS);
      return true;
    } catch (err) {
      console.error("tc-note: save failed", err);
      setStatus(`save-error:${String(err)}`);
      return false;
    }
  }

  // Autosave: debounce edits, then persist via mistlib's storage_add. Never
  // persist a draft until it has a title or body.
  useEffect(() => {
    window.clearTimeout(saveTimerRef.current);
    const saved = savedRef.current;
    if (saved.id === activeId && saved.title === title && saved.content === content) return;
    const alreadyPersisted = notes.some((n) => n.id === activeId);
    if (content.trim() === "" && title.trim() === "" && !alreadyPersisted) return;
    saveTimerRef.current = window.setTimeout(() => {
      void flushSave(activeId);
    }, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(saveTimerRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, title, content]);

  function switchTo(id: string, initialTitle: string, initialContent: string) {
    setLoadFailure(null);
    window.clearTimeout(saveTimerRef.current);

    setActiveId(id);
    setTitle(initialTitle);
    setContent(initialContent);
    setBlocksSnapshot(splitBlocks(initialContent));
    setActiveBlockIndex(null);
    savedRef.current = { id, title: initialTitle, content: initialContent };
  }

  async function selectNoteWithResult(id: string): Promise<boolean> {
    const request = ++navigation.current;
    if (id === currentRef.current.activeId) return true;
    if (!await flushSave(currentRef.current.activeId) || request !== navigation.current) return false;
    // Kept while the same note is retried, so its explanation doesn't flicker.
    setLoadFailure((failure) => (failure?.id === id ? failure : null));
    setStatus("loading");
    try {
      let meta: NoteMeta | undefined;
      let markdown: string;
      for (;;) {
        meta = listNotes().find((note) => note.id === id);
        if (!meta) throw new Error("Note is unavailable");
        markdown = await loadNote(id);
        if (!await flushSave(currentRef.current.activeId) || request !== navigation.current) return false;
        const latest = listNotes().find((note) => note.id === id);
        if (latest?.cid === meta.cid && latest.title === meta.title) break;
      }
      // If the stored title is just what we would auto-derive anyway (or a
      // legacy "Untitled"), reopen it in "auto" mode so it keeps tracking
      // the first content line instead of freezing at an old value.
      const stored = meta.title;
      const auto = isAutoTitle(id, stored, markdown);
      switchTo(id, auto ? "" : stored, markdown);
      setStatus("");
      return true;
    } catch (err) {
      if (request === navigation.current) {
        const detail = String(err);
        setStatus(`load-error:${detail}`);
        const listed = listNotes().find((note) => note.id === id);
        setLoadFailure(listed ? { id, title: listed.title, detail } : null);
      }
      return false;
    }
  }

  function closeLoadFailure() {
    navigation.current++;
    setLoadFailure(null);
    setStatus((current) => (current === "loading" || current.startsWith("load-error:") ? "" : current));
  }

  async function selectNote(id: string) {
    await selectNoteWithResult(id);
  }

  // Opens `id` if a local note with that id already exists, otherwise
  // creates one starting from `initialContent`/`initialTitle` — used to bind
  // the editor to a specific note id that came from outside this session
  // (a collab room's shared note id, a `?note=` deep link) rather than the
  // locally-generated `newId()` this hook otherwise starts with.
  async function openOrCreateNote(id: string, initialTitle = "", initialContent = "") {
    if (id === currentRef.current.activeId) return true;
    if (listNotes().some((note) => note.id === id)) return selectNoteWithResult(id);
    const request = ++navigation.current;
    if (!await flushSave(currentRef.current.activeId) || request !== navigation.current) return false;
    switchTo(id, initialTitle, initialContent);
    return true;
  }

  async function startNewNote(folderId: string | null = null, name = "") {
    const request = ++navigation.current;
    if (!await flushSave(currentRef.current.activeId) || request !== navigation.current) return;
    if (name) {
      const existing = resolveWikiLink(listNotes(), name);
      if (existing) {
        await selectNote(existing.id);
        return;
      }
    }
    const id = newId();
    pendingFolderRef.current = folderId ? { id, folderId } : null;
    switchTo(id, "", "");
    setTitle(name);
    setStatus("");
    requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
  }

  return {
    activeId,
    title,
    setTitle,
    content,
    setContent,
    blocksSnapshot,
    setBlocksSnapshot,
    activeBlockIndex,
    setActiveBlockIndex,
    status,
    retrySave,
    loadFailure,
    closeLoadFailure,
    /** Saves whatever is pending; resolves false when that failed. */
    flush: () => flushSave(currentRef.current.activeId),
    hasSaved,
    titleInputRef,
    selectNote,
    /** Like selectNote, reporting whether the note is now open. */
    openNote: selectNoteWithResult,
    startNewNote,
    openOrCreateNote,
  };
}
