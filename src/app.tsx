import { resolveWikiLink } from "./lib/wikiLinks";
import { roomRevoked } from "./lib/vault/indexMetadata";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import {
  createFolder,
  createNote,
  deleteFolder,
  deleteNote,
  listFolders,
  joinFolder,
  migrateFolderRooms,
  listNotes,
  restoreFolder,
  restoreNote,
  saveNote,
  setFolderRoom,
  setNoteFolder,
  type Folder,
  type NoteMeta,
} from "./lib/mistlib";
import { currentNodeId } from "./lib/mistNode";
import { extractOutline } from "./lib/outline";
import { joinBlocks, splitBlocks } from "./lib/blocks";
import { collectBibliography } from "./lib/bibtex";
import { isImeComposing, isNarrowScreen, isNewNoteShortcut, isOutsideNoteBody, newId } from "./lib/util";
import { importDocument } from "./lib/importDocument";
import { startAutoImport } from "./lib/autoImport";
import { createNoteInboxActions, noteInboxTopic } from "./lib/noteInbox";
import { isMeetingInboxNote, startMeetingInbox } from "./lib/meetingInbox";
import { readShared, subscribeShared } from "./lib/sharedBus";
import { schedulePublishNoteDocIndex } from "./lib/noteDocExport";
import { subscribeNoteChanges } from "./lib/noteChanges";
import { captureVaultLink, hasPendingVaultLink } from "./lib/vault/link";
import { folderRestorePending } from "./lib/vault/folderLifecycle";
import { prepareDeleteOldFolderHead, startFolderVaults } from "./lib/vault";
import { createBlockActions, pendingBlockCaret } from "./lib/blockActions";
import {
  rangeText,
  readCrossBlockSelection,
  replaceBlocks,
  replaceRange,
  undoRangeEdit,
  type RangeEdit,
} from "./lib/rangeSelection";
import { useNoteSession } from "./hooks/useNoteSession";
import { useNoteSelection } from "./hooks/useNoteSelection";
import { useNoteUrlSync } from "./hooks/useNoteUrlSync";
import { useToast } from "./hooks/useToast";
import { useNarrowScreen } from "./hooks/useNarrowScreen";
import { useStorageProtection } from "./hooks/useStorageProtection";
import { useWindowLayout } from "./hooks/useWindowLayout";
import type { WindowId } from "./lib/windowLayout";
import { folderSync } from "./lib/folderSync";
import { validRoom } from "./lib/folderRecords";
import { useCollab } from "./hooks/useCollab";
import { useLlmSettings } from "./hooks/useLlmSettings";
import { useLlmNet } from "./hooks/useLlmNet";
import { useAppSettings, useT } from "./hooks/useAppSettings";
import { Sidebar } from "./components/Sidebar";
import { StorageProtectionOffer } from "./components/StorageProtectionOffer";
import { EditorToolbar } from "./components/EditorToolbar";
import { BlockEditor } from "./components/BlockEditor";
import { NoteWorkspace } from "./components/NoteWorkspace";
import { MeetingShareDialog } from "./components/MeetingShareDialog";
import { Toast } from "./components/Toast";
import { SettingsModal } from "./components/SettingsModal";
import { LlmChatPanel } from "./components/LlmChatPanel";
import { ReviewPanel } from "./components/ReviewPanel";
import { WindowShell } from "./components/WindowShell";
import { WorkspaceMenu } from "./components/WorkspaceMenu";
import { CollabButton } from "./components/CollabButton";
import { Icon } from "./components/Icon";
import { saveStatus } from "./components/saveStatus";
import { HistoryPanel } from "./components/HistoryPanel";
import { GlobalSearchModal } from "./components/GlobalSearchModal";
import { TranslateHoverLayer } from "./components/TranslateHoverLayer";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { OnboardingOverlay } from "./components/OnboardingOverlay";
import { AiQueueIndicator } from "./components/AiQueueIndicator";
import {
  completeOnboarding,
  shouldShowOnboarding,
  subscribeOnboardingRequests,
} from "./lib/onboarding";
import "./app.css";

const noManualShares = new Set<string>();

export function App() {
  const t = useT();
  const { language } = useAppSettings();
  const [notes, setNotes] = useState<NoteMeta[]>(() => listNotes());
  const [folders, setFolders] = useState<Folder[]>(() => { migrateFolderRooms(); return listFolders(); });
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(
    () => new Set(listFolders().map((f) => f.id)),
  );
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [query, setQuery] = useState("");
  // On narrow screens the sidebar is a fixed overlay (see layout.css), so it
  // starts closed there instead of covering the editor.
  const [sidebarOpen, setSidebarOpen] = useState(() => !isNarrowScreen());
  // Wide screens tile everything into windows; narrow ones keep the overlay
  // sidebar and drawers.
  const narrow = useNarrowScreen();
  useEffect(() => {
    if (narrow) setSidebarOpen(false);
  }, [narrow]);
  const layout = useWindowLayout();
  const storageProtection = useStorageProtection();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchMode, setSearchMode] = useState<"full" | "title" | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [meetingShareDraft, setMeetingShareDraft] = useState<{ noteId: string; title: string; markdown: string } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const { toasts, showToast, dismissToast } = useToast();
  const session = useNoteSession(notes, setNotes, () => showToast(t("wiki.updateFailed")));
  useEffect(() => subscribeNoteChanges((change) => {
    if (change.origin === "local" && !change.external) return;
    migrateFolderRooms();
    setNotes(listNotes());
    setFolders(listFolders());
    schedulePublishNoteDocIndex();
  }), []);
  const llmSettings = useLlmSettings();
  const [settingsOpen, setSettingsOpen] = useState(hasPendingVaultLink);
  const [settingsRevision, setSettingsRevision] = useState(0);
  // The chat, review, and history panels share the right-edge slot, so only
  // one can be open at a time.
  const [panel, setPanel] = useState<"chat" | "review" | "history" | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(() => shouldShowOnboarding());

  useEffect(() => {
    const onHashChange = () => {
      if (captureVaultLink()) {
        setSettingsRevision((revision) => revision + 1);
        setSettingsOpen(true);
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Settings' "show the setup guide again" button lives deep in the modal
  // tree, so it reaches this overlay through the onboarding request channel.
  useEffect(() => subscribeOnboardingRequests(() => setOnboardingOpen(true)), []);

  // Closing at any step counts as done — the wizard must never reappear
  // uninvited once dismissed.
  function closeOnboarding() {
    setOnboardingOpen(false);
    completeOnboarding();
  }

  // First run with no notes: the welcome button drops the user straight
  // into a new note (title field focused) rather than the empty-state CTA.
  function finishOnboardingWithFirstNote() {
    setOnboardingOpen(false);
    completeOnboarding(handleNewNote);
  }

  function togglePanel(name: "chat" | "review" | "history") {
    setPanel((current) => (current === name ? null : name));
  }
  const { activeId, title, content, blocksSnapshot, activeBlockIndex, setActiveBlockIndex } = session;
  useEffect(() => setMeetingShareDraft(null), [activeId]);

  // Current-state refs for callbacks that outlive a render (toast undo, the
  // []-deps shortcut effect) — their closures must not act on stale state.
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const blocksSnapshotRef = useRef(blocksSnapshot);
  blocksSnapshotRef.current = blocksSnapshot;
  // Kept current every render so the []-deps note-inbox subscription below
  // (which can fire long after mount, well after activeId/dirty/etc. have
  // moved on) always opens notes through session's *current* selectNote
  // closure rather than a stale one from the render it was created in.
  const selectNoteRef = useRef(session.selectNote);
  selectNoteRef.current = session.selectNote;

  // The subscriptions outlive renders, so toasts follow live language switches.
  const tRef = useRef(t);
  tRef.current = t;
  useEffect(
    () =>
      startAutoImport((count) => {
        setNotes(listNotes());
        setFolders(listFolders());
        schedulePublishNoteDocIndex();
        showToast(tRef.current("app.notesAutoImported", { count }));
      }),
    [],
  );

  useEffect(() => startMeetingInbox((created) => {
    setNotes(listNotes());
    setFolders(listFolders());
    setExpandedFolders((previous) => {
      const expanded = new Set(previous);
      for (const note of created) if (note.folderId) expanded.add(note.folderId);
      return expanded;
    });
    schedulePublishNoteDocIndex();
    const latest = created[created.length - 1];
    showToast(tRef.current("meetingShare.imported", { title: latest.title }), () => {
      void selectNoteRef.current(latest.id);
      revealNoteRef.current();
    }, "meetingShare.openNote");
  }), []);

  // Files sent from tc-storage ("open in tc-note" on a text file preview)
  // land here via the shared bus's note-inbox topic (see lib/noteInbox.ts).
  // Best-effort: any failure to read/subscribe is logged and swallowed so it
  // never breaks startup, mirroring tc-storage's own appDriveInbox wiring.
  useEffect(() => {
    const noteInbox = createNoteInboxActions((created) => {
      setNotes(listNotes());
      setFolders(listFolders());
      schedulePublishNoteDocIndex();
      showToast(tRef.current("app.notesAutoImported", { count: created.length }));
      const newest = created[created.length - 1];
      if (newest) {
        selectNoteRef.current(newest.id);
        revealNoteRef.current();
      }
    });
    try {
      const existing = readShared(noteInboxTopic);
      if (existing) noteInbox.importFromInbox(existing);
    } catch (error) {
      console.warn("note-inbox: failed to read initial record", error);
    }
    try {
      return subscribeShared(noteInboxTopic, (record) => noteInbox.importFromInbox(record));
    } catch (error) {
      console.warn("note-inbox: failed to subscribe", error);
      return undefined;
    }
  }, []);

  // Full-index republish on every launch (see lib/noteDocExport.ts) covers
  // any note saved/deleted/restored while this side channel didn't exist yet
  // or tc-storage was mid-rollout, without needing a migration step.
  useEffect(() => {
    schedulePublishNoteDocIndex();
  }, []);

  useNoteUrlSync({ activeId, notes, selectNote: session.selectNote });

  // Block selection (Cmd/Ctrl+A, Shift+Click, copy/cut/delete). `selectionAnchorRef`
  // is the block a shift-click range is measured from — the last block that was
  // either active for editing or the target of a plain click.
  const [selectedBlocks, setSelectedBlocks] = useState<Set<number>>(new Set());
  const selectionAnchorRef = useRef<number | null>(null);
  // The moving end of a keyboard (Shift+Arrow) block-range selection — the
  // block the range currently extends *to*, measured from selectionAnchorRef.
  const selectionFocusRef = useRef<number | null>(null);

  const activeMeta = notes.find((n) => n.id === activeId);
  const activeFolder = activeMeta?.folderId ? folders.find((f) => f.id === activeMeta.folderId) : undefined;
  const folderRoomId = activeFolder?.roomId ?? null;

  const invite = useRef(new URLSearchParams(window.location.search));
  const [, refreshRooms] = useState(0);
  useEffect(() => {
    const off = folderSync.subscribe(() => refreshRooms(n => n + 1));
    folderSync.start();
    const room = invite.current.get("room");
    const stopVaults = startFolderVaults(validRoom(room) ? room : null, invite.current.get("mistl"));
    return () => { stopVaults(); off(); folderSync.dispose(); };
  }, []);

  const collab = useCollab({
    title,
    blocksSnapshot,
    setTitle: session.setTitle,
    setBlocksSnapshot: session.setBlocksSnapshot,
    setContent: session.setContent,
    activeBlockIndex,
    noteId: activeId,
    folderRoomId,
  });

  const llmNet = useLlmNet({
    shared: llmSettings.shared, settings: llmSettings.settings, settingsOpen,
  });

  useEffect(() => {
    const room = invite.current.get("room");
    if (!room) return;
    if (roomRevoked(room)) { showToast(t("folderShare.revokedRoom")); return; }
    if (!validRoom(room)) { showToast(t("app.joinRoomFailed")); return; }
    const folder = joinFolder(room, t("folderShare.joinedFolder"));
    setFolders(listFolders());
    setExpandedFolders(prev => new Set(prev).add(folder.id));
    folderSync.prioritize(room);
    const url = new URL(window.location.href);
    url.searchParams.delete("room");
    url.searchParams.delete("mistl");
    window.history.replaceState(window.history.state, "", url.toString());
  }, []);
  useEffect(() => {
    const room = invite.current.get("room");
    const id = invite.current.get("note");
    const folder = folders.find(f => f.roomId === room);
    if (id && folder && notes.some(n => n.id === id && n.folderId === folder.id)) {
      invite.current.delete("note");
      void session.selectNote(id);
    }
  }, [notes, folders]);

  function handleCollabShare() {
    if (activeFolder && folderRoomId) setFolders(setFolderRoom(activeFolder.id, folderRoomId));
  }
  async function handleCollabJoinById(input: string): Promise<string | null> {
    const room = input.trim();
    if (roomRevoked(room)) return t("folderShare.revokedRoom");
    if (!validRoom(room)) return t("useCollab.invalidRoomId");
    const folder = joinFolder(room, t("folderShare.joinedFolder"));
    setFolders(listFolders());
    setExpandedFolders(prev => new Set(prev).add(folder.id));
    folderSync.prioritize(room);
    return null;
  }
  function handleCollabLeave() {
    if (activeFolder) handleSetFolderRoom(activeFolder.id, null);
  }

  // The browser tab shows the note being edited.
  useEffect(() => {
    document.title = title.trim() ? title : "TC Note";
  }, [title]);

  const outline = useMemo(() => extractOutline(content), [content]);
  // Note-wide citekey -> entry map, collected from every ```bibtex block in
  // the note (see collectBibliography) -- threaded down to each Block so a
  // "@key" mention anywhere becomes a hoverable reference when its entry
  // exists, regardless of which block defines it.
  const bibliography = useMemo(() => collectBibliography(blocksSnapshot), [blocksSnapshot]);

  const searched = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return notes;
    return notes.filter(
      (n) => n.title.toLowerCase().includes(q) || n.preview.toLowerCase().includes(q),
    );
  }, [notes, query]);

  const folderIds = new Set(folders.map((folder) => folder.id));
  const unfiledNotes = searched.filter((n) => n.folderId === null || !folderIds.has(n.folderId));

  // Sidebar multi-selection (Shift/Ctrl+click on note rows). It lives here,
  // not in Sidebar, because the bulk actions it enables are the same note
  // mutations the single-note handlers above already own.
  const existingNoteIds = useMemo(() => new Set(notes.map((n) => n.id)), [notes]);
  const noteSelection = useNoteSelection(existingNoteIds);

  function notesInFolder(folderId: string): NoteMeta[] {
    return searched.filter((n) => n.folderId === folderId);
  }

  function toggleFolderExpanded(id: string) {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleCreateFolder(e: JSX.TargetedEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = newFolderName.trim();
    if (!name) {
      setCreatingFolder(false);
      return;
    }
    const folder = createFolder(name);
    setFolders(listFolders());
    setExpandedFolders((prev) => new Set(prev).add(folder.id));
    setNewFolderName("");
    setCreatingFolder(false);
  }

  function handleDeleteFolder(id: string, name: string, e: JSX.TargetedMouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    const folder = folders.find((f) => f.id === id);
    if (!folder || folderRestorePending(folder.roomId)) return;
    const affectedNoteIds = notes.filter((n) => n.folderId === id).map((n) => n.id);

    const result = deleteFolder(id);
    setFolders(result.folders);
    setNotes(result.notes.sort((a, b) => b.updatedAt - a.updatedAt));

    showToast(t("app.folderDeleted", { name }), () => {
      restoreFolder(folder);
      affectedNoteIds.forEach((noteId) => setNoteFolder(noteId, id));
      setFolders(listFolders());
      setNotes(listNotes());
    });
  }

  // One code path for "move note(s) into a folder": the row menu passes a
  // single id, a drag or the bulk bar can pass many. Only a real bulk move
  // announces itself with an undo toast — moving one note by hand is
  // self-evident, and reversible with the same menu that did it.
  function handleBulkMoveFolder(ids: string[], folderId: string | null) {
    if (ids.length === 0) return;
    const previous = ids.map(
      (id) => [id, notes.find((n) => n.id === id)?.folderId ?? null] as const,
    );
    let index = notes;
    for (const id of ids) index = setNoteFolder(id, folderId);
    setNotes(index.slice().sort((a, b) => b.updatedAt - a.updatedAt));
    if (ids.length === 1) return;
    noteSelection.clear();
    showToast(t("app.notesMoved", { count: ids.length }), () => {
      previous.forEach(([id, prevFolderId]) => setNoteFolder(id, prevFolderId));
      setNotes(listNotes());
    });
  }

  function handleMoveFolder(id: string, folderId: string | null) {
    handleBulkMoveFolder([id], folderId);
  }

  function handleBulkDelete(ids: string[]) {
    // Capture the metadata before deleting: mistlib never removes the blobs,
    // so undo only has to put these index entries back (same trick as the
    // single-note delete below).
    const metas = notes.filter((n) => ids.includes(n.id));
    if (metas.length === 0) return;
    metas.forEach((meta) => deleteNote(meta.id));
    setNotes(listNotes());
    schedulePublishNoteDocIndex();
    if (metas.some((meta) => meta.id === activeId)) session.startNewNote();
    noteSelection.clear();

    const openId = metas.find((meta) => meta.id === activeId)?.id;
    showToast(t("app.notesDeleted", { count: metas.length }), () => {
      const onBlank = !listNotes().some((note) => note.id === activeIdRef.current);
      metas.forEach((meta) => restoreNote(meta));
      setNotes(listNotes());
      schedulePublishNoteDocIndex();
      // Bring back the note the user was reading, unless they have moved on.
      if (openId && onBlank) void selectNoteRef.current(openId);
    });
  }

  function handleSetFolderRoom(folderId: string, roomId: string | null) {
    const oldRoom = roomId === null ? folders.find(folder => folder.id === folderId)?.roomId : null;
    // Capture election and the acknowledged head while this room is still joined.
    const deleteOldHead = oldRoom ? prepareDeleteOldFolderHead(oldRoom) : undefined;
    const next = setFolderRoom(folderId, roomId);
    setFolders(next);
    if (oldRoom && next.some(folder => folder.id === folderId && folder.roomId !== oldRoom)) void deleteOldHead?.();
  }

  function handleDelete(id: string, name: string, e: JSX.TargetedMouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    const meta = notes.find((n) => n.id === id);
    if (!meta) return;

    const wasOpen = id === activeId;
    deleteNote(id);
    setNotes(listNotes());
    schedulePublishNoteDocIndex();
    if (wasOpen) session.startNewNote();

    showToast(t("app.noteDeleted", { name: name || t("pageTitle.placeholder") }), () => {
      const onBlank = !listNotes().some((note) => note.id === activeIdRef.current);
      restoreNote(meta);
      setNotes(listNotes());
      schedulePublishNoteDocIndex();
      if (wasOpen && onBlank) void selectNoteRef.current(id);
    });
  }

  // Restoring a past version goes through the exact same setters a normal
  // edit uses (session.setContent/setBlocksSnapshot) rather than writing
  // straight to storage — so the change marks the session dirty, autosave
  // persists it as a brand-new version (making the restore itself
  // undoable via history), and — when a collab room is live — useCollab's
  // local-to-Yjs mirror effect (keyed off this same blocksSnapshot/title
  // state) picks it up and broadcasts it to peers exactly like any other
  // local edit. Nothing here needs to special-case the collab session.
  function handleRestoreVersion(markdown: string) {
    session.setBlocksSnapshot(splitBlocks(markdown));
    session.setContent(markdown);
    showToast(t("history.restored"));
  }

  function handleRestoreVersionFailed() {
    showToast(t("history.restoreFailed"));
  }

  // Opening or creating a note must end with the note on screen: the sidebar
  // overlays it on narrow screens, and its window can be closed on wide ones.
  function revealNote() {
    if (isNarrowScreen()) setSidebarOpen(false);
    else layout.open("note");
  }
  const revealNoteRef = useRef(revealNote);
  revealNoteRef.current = revealNote;

  function handleSelectNote(id: string) {
    session.selectNote(id);
    revealNote();
  }

  const wikiTitles = useMemo(() => notes.map((note) => note.title), [notes]);

  function handleOpenWikiLink(target: string) {
    const note = resolveWikiLink(listNotes(), target);
    if (note) handleSelectNote(note.id);
    else {
      void session.startNewNote(activeMeta?.folderId ?? null, target);
      revealNote();
    }
  }

  function handleNewNote() {
    session.startNewNote();
    revealNote();
  }

  async function handleMeetingNote() {
    const title = t("meetingTemplate.title");
    const markdown = [
      t("meetingTemplate.agenda"),
      t("meetingTemplate.decisions"),
      t("meetingTemplate.actions"),
    ].map((heading) => `## ${heading}`).join("\n\n");
    try {
      const note = await saveNote(newId(), title, markdown);
      setNotes(listNotes());
      schedulePublishNoteDocIndex();
      handleSelectNote(note.id);
    } catch (error) {
      showToast(t("editorToolbar.status.saveError", { detail: String(error) }));
    }
  }

  function handleToday() {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    const date = `${now.getFullYear()}-${month}-${day}`;
    try {
      const id = `daily-${currentNodeId()}-${date}`;
      createNote(id, date);
      setNotes(listNotes());
      handleSelectNote(id);
    } catch (error) {
      showToast(t("editorToolbar.status.saveError", { detail: String(error) }));
    }
  }

  // "+" on a folder header: start a note already destined for that folder, and
  // expand the folder so the user sees where it lands once they type.
  function handleNewNoteInFolder(folderId: string) {
    session.startNewNote(folderId);
    setExpandedFolders((prev) => new Set(prev).add(folderId));
    revealNote();
  }
  // The Alt+N effect below registers once ([] deps); going through a ref keeps
  // it calling the current closure instead of a first-render one whose stale
  // `dirty` would skip flushing unsaved edits.
  const handleNewNoteRef = useRef(handleNewNote);
  handleNewNoteRef.current = handleNewNote;

  const firstNoteImportRef = useRef<HTMLInputElement>(null);

  async function handleImportFile(file: File, accept: string, openImported = false) {
    const formats = accept.split(",");
    const fileName = file.name.toLowerCase();
    if (!formats.some((format) => fileName.endsWith(format))) {
      showToast(t("import.unsupportedFormat", { formats: formats.join(", ") }));
      return;
    }

    let result;
    try {
      const text = await file.text();
      result = await importDocument(file.name, text, activeMeta?.folderId ?? null);
    } catch {
      showToast(t("import.failed"));
      return;
    }
    if (!result.ok) {
      showToast(t(`import.${result.error}`, { formats: formats.join(", ") }));
      return;
    }
    setNotes(listNotes());
    schedulePublishNoteDocIndex();
    if (openImported && result.notes[0]) handleSelectNote(result.notes[0].id);
    showToast(t("app.notesImported", { count: result.notes.length }));
  }

  const blockActions = createBlockActions({
    content,
    blocksSnapshot,
    activeBlockIndex,
    setBlocksSnapshot: session.setBlocksSnapshot,
    setContent: session.setContent,
    setActiveBlockIndex,
  });

  // Selects every block between anchor and focus (inclusive), recording focus
  // as the moving end so a subsequent Shift+Arrow keeps extending from there.
  function selectBlockRange(anchor: number, focus: number) {
    const [lo, hi] = anchor <= focus ? [anchor, focus] : [focus, anchor];
    const range = new Set<number>();
    for (let i = lo; i <= hi; i++) range.add(i);
    selectionAnchorRef.current = anchor;
    selectionFocusRef.current = focus;
    setSelectedBlocks(range);
    setActiveBlockIndex(null);
  }

  function handleActivateBlock(index: number) {
    // A click or key activation places its own caret.
    pendingBlockCaret.target = null;
    setSelectedBlocks(new Set());
    selectionAnchorRef.current = index;
    selectionFocusRef.current = index;
    setActiveBlockIndex(index);
  }

  // Arrow-up/down carried the caret out of `index` and into its neighbour —
  // re-anchor block selection on whichever block now holds the caret, so a
  // following Shift+Arrow extends from there rather than from wherever the
  // caret happened to be before.
  function handleNavigateBlock(index: number, direction: 1 | -1, column: number, x?: number): boolean {
    // Above the first block is the title.
    if (index === 0 && direction === -1) {
      const input = session.titleInputRef.current;
      if (!input) return false;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      return true;
    }
    if (!blockActions.focusAdjacentBlock(index, direction, column, x)) return false;
    selectionAnchorRef.current = index + direction;
    selectionFocusRef.current = index + direction;
    return true;
  }

  function handleEnterBody() {
    handleActivateBlock(0);
    pendingBlockCaret.target = { index: 0, caret: 0 };
  }

  // Puts the caret in a block after a block selection is dismissed by a key.
  function editBlockAt(index: number, caret: number) {
    handleActivateBlock(index);
    pendingBlockCaret.target = { index, caret };
  }

  // Applies a delete or paste over a selection that covered blocks `from`–`to`.
  function applyRangeEdit(result: RangeEdit, from: number, to: number) {
    const noteId = activeId;
    const before = blocksSnapshot;
    session.setBlocksSnapshot(result.blocks);
    session.setContent(joinBlocks(result.blocks));
    window.getSelection()?.removeAllRanges();
    editBlockAt(result.activeIndex, result.caret);
    showToast(t("app.blocksDeleted", { count: to - from + 1 }), () => {
      if (activeIdRef.current !== noteId) return;
      const restored = undoRangeEdit(blocksSnapshotRef.current, before, result.blocks, { from, to });
      setActiveBlockIndex(null);
      session.setBlocksSnapshot(restored);
      session.setContent(joinBlocks(restored));
    });
  }

  function crossBlockSelection() {
    const editor = document.querySelector<HTMLElement>(".block-editor");
    return editor ? readCrossBlockSelection(editor, blocksSnapshot) : null;
  }

  function handleShiftSelectBlock(index: number) {
    const anchor = selectionAnchorRef.current ?? activeBlockIndex ?? index;
    selectBlockRange(anchor, index);
  }

  // Shift+Down/Up pressed at the edge of the block being edited: leave text
  // editing and select this block plus the adjacent one, so the user can keep
  // extending a block selection across blocks with the keyboard.
  function handleExtendBlockSelection(index: number, direction: 1 | -1) {
    const focus = Math.max(0, Math.min(blocksSnapshot.length - 1, index + direction));
    selectBlockRange(index, focus);
  }

  function clearBlockSelection() {
    setSelectedBlocks(new Set());
  }

  function selectAllBlocks() {
    setActiveBlockIndex(null);
    setSelectedBlocks(new Set(blocksSnapshot.map((_, i) => i)));
    // Anchor at the top, focus at the bottom, so a following Shift+Up shrinks
    // the selection from the end rather than jumping somewhere arbitrary.
    selectionAnchorRef.current = 0;
    selectionFocusRef.current = Math.max(0, blocksSnapshot.length - 1);
  }

  async function copySelectedBlocksToClipboard(): Promise<void> {
    const sorted = Array.from(selectedBlocks).sort((a, b) => a - b);
    const text = sorted.map((i) => blocksSnapshot[i]).join("\n\n");
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": new Blob([text], { type: "text/plain" }),
            "text/markdown": new Blob([text], { type: "text/markdown" }),
          }),
        ]);
        return;
      }
    } catch {
      // fall through to plain-text copy
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // clipboard unavailable (permissions, insecure context, etc.) — no-op
    }
  }

  function deleteSelectedBlocks() {
    const count = selectedBlocks.size;
    if (count === 0) return;
    // Capture the removed blocks with their positions so the toast's undo can
    // re-insert just those blocks into the *current* state — restoring a whole
    // pre-delete snapshot would wipe edits made during the toast window, and
    // the toast can outlive a note switch, so undo must also refuse to write
    // into a different note (see the activeIdRef guard).
    const noteId = activeId;
    const removed = Array.from(selectedBlocks)
      .sort((a, b) => a - b)
      .map((i) => [i, blocksSnapshot[i]] as const);
    blockActions.removeBlocks(Array.from(selectedBlocks));
    clearBlockSelection();
    showToast(t("app.blocksDeleted", { count }), () => {
      if (activeIdRef.current !== noteId) return;
      const restored = blocksSnapshotRef.current.slice();
      for (const [index, block] of removed) {
        restored.splice(Math.min(index, restored.length), 0, block);
      }
      session.setBlocksSnapshot(restored);
      session.setContent(joinBlocks(restored));
    });
  }

  // Selection shortcuts, active only while no block is being edited (plain
  // Cmd/Ctrl+A while editing selects text natively; escalation to block
  // selection is handled inside Block.tsx's own keydown).
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !isImeComposing(e) && selectedBlocks.size > 0) {
        clearBlockSelection();
        return;
      }
      // Keys typed in a field, dialog or side panel belong to it, not to the
      // note's block selection.
      if (activeBlockIndex !== null || isOutsideNoteBody(e.target)) return;
      if ((e.ctrlKey || e.metaKey) && e.key === "a") {
        e.preventDefault();
        selectAllBlocks();
        return;
      }
      // Grow/shrink an existing block selection with the keyboard: Shift+Down
      // moves the focus end down a block, Shift+Up moves it up, re-deriving the
      // range from the fixed anchor (so pressing back up past the anchor flips
      // the selection to the other side, matching native text-selection feel).
      if (selectedBlocks.size > 0 && e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        const anchor = selectionAnchorRef.current ?? 0;
        const focus = selectionFocusRef.current ?? anchor;
        const nextFocus = Math.max(
          0,
          Math.min(blocksSnapshot.length - 1, focus + (e.key === "ArrowDown" ? 1 : -1)),
        );
        selectBlockRange(anchor, nextFocus);
        return;
      }
      if (selectedBlocks.size === 0) {
        if (e.key !== "Delete" && e.key !== "Backspace") return;
        const range = crossBlockSelection();
        if (!range) return;
        e.preventDefault();
        applyRangeEdit(replaceRange(blocksSnapshot, range), range.start.index, range.end.index);
        return;
      }
      // Plain arrows and Enter return from block selection to typing, the way
      // they collapse a text selection.
      // (A focused block that already handled the key wins.)
      if (!e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        const first = Math.min(...selectedBlocks);
        const last = Math.max(...selectedBlocks);
        const onControl = e.target instanceof Element && !!e.target.closest("button, a, summary");
        if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
          e.preventDefault();
          editBlockAt(first, 0);
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowRight" || (e.key === "Enter" && !onControl)) {
          e.preventDefault();
          editBlockAt(last, blocksSnapshot[last]?.length ?? 0);
          return;
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "c") {
        e.preventDefault();
        copySelectedBlocksToClipboard();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "x") {
        e.preventDefault();
        copySelectedBlocksToClipboard().then(() => deleteSelectedBlocks());
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        deleteSelectedBlocks();
      }
    }
    // Copy and cut of a mouse selection spanning blocks yield markdown, and
    // pasting replaces it (or the selected blocks).
    function onCopyOrCut(e: ClipboardEvent) {
      if (activeBlockIndex !== null || isOutsideNoteBody(e.target)) return;
      const range = crossBlockSelection();
      if (!range || !e.clipboardData) return;
      e.preventDefault();
      const text = rangeText(blocksSnapshot, range);
      e.clipboardData.setData("text/plain", text);
      e.clipboardData.setData("text/markdown", text);
      if (e.type === "cut") {
        applyRangeEdit(replaceRange(blocksSnapshot, range), range.start.index, range.end.index);
      }
    }
    function onPaste(e: ClipboardEvent) {
      if (activeBlockIndex !== null || isOutsideNoteBody(e.target)) return;
      const text = e.clipboardData?.getData("text/plain");
      if (!text) return;
      if (selectedBlocks.size > 0) {
        e.preventDefault();
        const indices = Array.from(selectedBlocks);
        applyRangeEdit(replaceBlocks(blocksSnapshot, indices, text), Math.min(...indices), Math.max(...indices));
        return;
      }
      const range = crossBlockSelection();
      if (!range) return;
      e.preventDefault();
      applyRangeEdit(replaceRange(blocksSnapshot, range, text), range.start.index, range.end.index);
    }
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("copy", onCopyOrCut);
    document.addEventListener("cut", onCopyOrCut);
    document.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("copy", onCopyOrCut);
      document.removeEventListener("cut", onCopyOrCut);
      document.removeEventListener("paste", onPaste);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBlocks, activeBlockIndex, blocksSnapshot, activeId, t]);

  function handleEscalateSelectAll() {
    session.setActiveBlockIndex(null);
    selectAllBlocks();
  }

  // Clicking the empty canvas — beside or below the blocks, anywhere that
  // isn't a block, the title, or the outline — starts typing at the tail of
  // the note, like clicking into a document. Reuses the last block if it's
  // still empty, otherwise appends a fresh one.
  function handleCanvasClick(e: JSX.TargetedMouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement;
    if (target !== e.currentTarget && !target.classList.contains("block-editor")) return;
    // A drag-selection released over empty space ends in a click too.
    if (window.getSelection()?.isCollapsed === false) return;
    clearBlockSelection();
    const last = blocksSnapshot[blocksSnapshot.length - 1];
    if (last !== undefined && last.trim() === "") {
      setActiveBlockIndex(blocksSnapshot.length - 1);
    } else {
      blockActions.addBlockAtEnd();
    }
  }

  // Global shortcuts: Alt+N for a new note (Ctrl/Cmd+N is browser-reserved
  // and can't be intercepted), Ctrl/Cmd+K for the sidebar title filter, and
  // Ctrl/Cmd+Shift+F for the full-text global search. e.code identifies the
  // physical key — on macOS Option+N types a dead key, so e.key never says
  // "n" there; ctrl/meta are excluded so AltGr chords don't create notes.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (isNewNoteShortcut(e)) {
        e.preventDefault();
        handleNewNoteRef.current();
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      // Ctrl/Cmd+Shift+F: full-text global search. Use e.code so Shift's
      // uppercasing of e.key ("f" -> "F") and non-Latin layouts don't matter.
      if (e.shiftKey && e.code === "KeyF") {
        e.preventDefault();
        setSearchMode("full");
        return;
      }
      if (!e.shiftKey && !e.altKey && e.code === "KeyO") {
        e.preventDefault();
        setSearchMode("title");
        return;
      }
      if (e.key === "k") {
        e.preventDefault();
        setSearchOpen(true);
        if (!isNarrowScreen()) layout.open("files");
        requestAnimationFrame(() => searchInputRef.current?.focus());
        return;
      }
      // Ctrl/Cmd+/: shortcuts cheat sheet. e.code so Shift/Alt variants
      // (which type other characters on some layouts) don't also trigger it.
      if (!e.shiftKey && !e.altKey && e.code === "Slash") {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const canShareMeeting = !!activeMeta && isMeetingInboxNote(activeMeta.id) && !!content.trim() &&
    session.status !== "loading" && !session.status.startsWith("load-error:");
  function openMeetingShare() {
    if (activeMeta) setMeetingShareDraft({ noteId: activeId, title: title.trim() || activeMeta.title, markdown: content });
  }

  async function handleProtectStorage() {
    showToast(t(`storageProtection.${await storageProtection.request()}`));
  }

  const sidebar = (
    <Sidebar
      docked={!narrow}
      open={sidebarOpen}
      onFullSearch={narrow ? undefined : () => setSearchMode("full")}
      query={query}
      onQueryChange={setQuery}
      onNewNote={handleNewNote}
      onToday={handleToday}
      onMeetingNote={handleMeetingNote}
      onNewNoteInFolder={handleNewNoteInFolder}
      onImportFile={handleImportFile}
      hasAnyNotes={notes.length > 0}
      searchOpen={searchOpen}
      onSearchOpenChange={setSearchOpen}
      searchInputRef={searchInputRef}
      unfiledNotes={unfiledNotes}
      folders={folders}
      notesInFolder={notesInFolder}
      expandedFolders={expandedFolders}
      onToggleFolderExpanded={toggleFolderExpanded}
      creatingFolder={creatingFolder}
      newFolderName={newFolderName}
      onNewFolderNameChange={setNewFolderName}
      onCreateFolder={handleCreateFolder}
      onCancelCreateFolder={() => {
        setNewFolderName("");
        setCreatingFolder(false);
      }}
      onStartCreateFolder={() => setCreatingFolder((v) => !v)}
      onDeleteFolder={handleDeleteFolder}
      onSetFolderRoom={handleSetFolderRoom}
      manuallySharedNoteIds={noManualShares}
      connectedNoteId={activeFolder?.shared && collab.peers.length > 0 ? activeId : null}
      activeId={activeId}
      onSelectNote={handleSelectNote}
      onDeleteNote={handleDelete}
      onMoveFolder={handleMoveFolder}
      selection={noteSelection}
      onBulkMoveFolder={handleBulkMoveFolder}
      onBulkDelete={handleBulkDelete}
    />
  );

  const noteBody = (
    <>
      <input
        ref={firstNoteImportRef}
        type="file"
        accept=".md"
        hidden
        onChange={(event) => {
          const input = event.currentTarget;
          const file = input.files?.[0];
          input.value = "";
          if (file) void handleImportFile(file, input.accept, true);
        }}
      />
      <NoteWorkspace
        docked={!narrow}
        notes={notes}
        activeId={activeId}
        activeMeta={activeMeta}
        outline={outline}
        markdownChars={content.length}
        collabPeers={collab.peers}
        onOpenNote={handleSelectNote}
        onJump={blockActions.jumpToOffset}
        onCanvasClick={handleCanvasClick}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onCreateFirstNote={onboardingOpen ? undefined : handleNewNote}
        onImportMarkdown={() => firstNoteImportRef.current?.click()}
        t={t}
      >
        <BlockEditor
          isFirstNote={notes.length === 0}
          titleInputRef={session.titleInputRef}
          title={title}
          onTitleChange={session.setTitle}
          blocks={blocksSnapshot}
          blockIds={collab.blockIds}
          activeBlockIndex={activeBlockIndex}
          onActivate={handleActivateBlock}
          onEnterBody={handleEnterBody}
          onChange={blockActions.updateBlock}
          onDeactivate={blockActions.deactivateBlock}
          onAddBlock={blockActions.addBlockAtEnd}
          onSplit={blockActions.splitBlockAtCursor}
          onMergeIntoPrevious={blockActions.mergeIntoPrevious}
          onMergeNext={blockActions.mergeNext}
          onSelectRange={selectBlockRange}
          onInsertAfter={blockActions.insertBlockAfter}
          onInsertBlocksAfter={blockActions.insertBlocksAfter}
          onFileTooLarge={(name) => showToast(t("blockEditor.fileTooLarge", { name }))}
          onImagePasteProcessing={() => showToast(t("imagePaste.processing"))}
          onImagePasteFailed={() => showToast(t("imagePaste.failed"))}
          onImagePasteTooLarge={(name) => showToast(t("imagePaste.tooLarge", { name }))}
          onEscalateSelectAll={handleEscalateSelectAll}
          onExtendBlockSelection={handleExtendBlockSelection}
          onNavigateBlock={handleNavigateBlock}
          selectedBlocks={selectedBlocks}
          onShiftSelectBlock={handleShiftSelectBlock}
          onClearSelection={clearBlockSelection}
          onReorder={blockActions.reorderBlock}
          collabPeers={collab.peers}
          bibliography={bibliography}
          wikiTitles={wikiTitles}
          onOpenWikiLink={handleOpenWikiLink}
        />
      </NoteWorkspace>
    </>
  );

  // Narrow screens open these as drawers with a close button; on wide screens
  // the window around them has its own.
  function renderChat(onClose?: () => void) {
    return (
      <LlmChatPanel net={llmNet} noteId={activeId ?? undefined} noteTitle={title} noteText={content} onClose={onClose} />
    );
  }
  function renderReview(onClose?: () => void) {
    return (
      <ReviewPanel
        net={llmNet}
        noteId={activeId ?? undefined}
        noteTitle={title}
        noteText={content}
        language={language}
        onClose={onClose}
      />
    );
  }
  function renderHistory(onClose?: () => void) {
    return (
      <HistoryPanel
        noteId={activeId}
        status={session.status}
        onClose={onClose}
        onRestore={handleRestoreVersion}
        onRestoreFailed={handleRestoreVersionFailed}
      />
    );
  }

  const windowLabels: Record<WindowId, string> = {
    files: t("window.files"),
    note: t("window.note"),
    ai: t("window.ai"),
    review: t("window.review"),
    history: t("window.history"),
  };

  function renderWindow(id: WindowId) {
    if (id === "files") return sidebar;
    if (id === "ai") return renderChat();
    if (id === "review") return renderReview();
    if (id === "history") return renderHistory();
    return (
      <>
        <div class="note-head">
          <CollabButton
            docked
            status={activeFolder?.shared ? collab.status : "idle"}
            roomId={activeFolder?.shared ? folderRoomId : null}
            roomSource={activeFolder ? "folder" : null}
            peers={collab.peers}
            user={collab.user}
            activeNoteId={activeId}
            onShare={handleCollabShare}
            onLeave={handleCollabLeave}
            onJoinById={handleCollabJoinById}
            onUpdateUser={collab.updateUser}
          />
          {canShareMeeting && (
            <button
              type="button"
              class="icon-btn"
              onClick={openMeetingShare}
              title={t("meetingShare.title")}
              aria-label={t("meetingShare.title")}
              aria-haspopup="dialog"
            >
              <Icon name="send" size={16} />
            </button>
          )}
          {saveStatus(t, session.status, session.retrySave)}
        </div>
        {noteBody}
      </>
    );
  }

  function isWindowVisible(id: WindowId): boolean {
    return layout.isOpen(id) && (layout.maximized === null || layout.maximized === id);
  }

  const closePanel = () => setPanel(null);

  return (
    <>
      {narrow ? (
        <div class="layout">
          {sidebar}

          {/* Scrim behind the overlay sidebar. */}
          {sidebarOpen && <div class="sidebar-backdrop" onClick={() => setSidebarOpen(false)} aria-hidden="true" />}

          <main class="editor-pane">
            <EditorToolbar
              sidebarOpen={sidebarOpen}
              onToggleSidebar={() => setSidebarOpen((v) => !v)}
              onQuickSwitch={() => setSearchMode("title")}
              status={session.status}
              onRetrySave={session.retrySave}
              activeId={activeId}
              collabStatus={activeFolder?.shared ? collab.status : "idle"}
              collabRoomId={activeFolder?.shared ? folderRoomId : null}
              collabRoomSource={activeFolder ? "folder" : null}
              collabPeers={collab.peers}
              collabUser={collab.user}
              onCollabShare={handleCollabShare}
              onCollabLeave={handleCollabLeave}
              onCollabJoinById={handleCollabJoinById}
              onCollabUpdateUser={collab.updateUser}
              onOpenSettings={() => setSettingsOpen(true)}
              onNewNote={handleNewNote}
              onFullSearch={() => setSearchMode("full")}
              chatOpen={panel === "chat"}
              onToggleChat={() => togglePanel("chat")}
              reviewOpen={panel === "review"}
              onToggleReview={() => togglePanel("review")}
              historyOpen={panel === "history"}
              onToggleHistory={() => togglePanel("history")}
              onShareMeeting={canShareMeeting ? openMeetingShare : undefined}
            />

            <StorageProtectionOffer hasSaved={session.hasSaved} />

            {noteBody}
          </main>
          {panel === "chat" && renderChat(closePanel)}
          {panel === "review" && renderReview(closePanel)}
          {panel === "history" && renderHistory(closePanel)}
        </div>
      ) : (
        <WindowShell
          layout={layout}
          labels={windowLabels}
          t={t}
          menu={() => (
            <WorkspaceMenu
              layout={layout}
              labels={windowLabels}
              unprotected={storageProtection.isProtected === false}
              onProtect={() => void handleProtectStorage()}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}
          render={renderWindow}
        />
      )}

      <Toast toasts={toasts} onDismiss={dismissToast} />

      {meetingShareDraft?.noteId === activeId && (
        <MeetingShareDialog
          title={meetingShareDraft.title}
          markdown={meetingShareDraft.markdown}
          onClose={() => setMeetingShareDraft(null)}
          onShared={() => {
            setMeetingShareDraft((current) => current === meetingShareDraft ? null : current);
            showToast(tRef.current("meetingShare.sent"));
          }}
        />
      )}

      {/* Background AI tasks (review/chat) outlive their panels, so the
          indicator is a global overlay; clicking a task jumps back to its
          note and reopens the panel that owns that kind of task. */}
      <AiQueueIndicator
        onOpenTask={(task) => {
          if (task.noteId && task.noteId !== activeId && notes.some((n) => n.id === task.noteId)) {
            handleSelectNote(task.noteId);
          }
          if (task.kind !== "review" && task.kind !== "chat") return;
          if (narrow) setPanel(task.kind);
          else layout.open(task.kind === "chat" ? "ai" : "review");
        }}
        isShown={(task) => !narrow && task.noteId === activeId &&
          ((task.kind === "chat" && isWindowVisible("ai")) || (task.kind === "review" && isWindowVisible("review")))}
      />

      <TranslateHoverLayer net={llmNet} language={language} />

      {searchMode && (
        <GlobalSearchModal
          key={searchMode}
          titleOnly={searchMode === "title"}
          notes={notes}
          folders={folders}
          onOpenNote={(id) => {
            handleSelectNote(id);
            setSearchMode(null);
          }}
          onClose={() => setSearchMode(null)}
        />
      )}

      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}

      {settingsOpen && !onboardingOpen && (
        <SettingsModal
          key={settingsRevision}
          localSettings={llmSettings.localAdapter}
          showToast={showToast}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {onboardingOpen && (
        <OnboardingOverlay
          onClose={closeOnboarding}
          onCreateFirstNote={notes.length === 0 ? finishOnboardingWithFirstNote : undefined}
        />
      )}
    </>
  );
}
