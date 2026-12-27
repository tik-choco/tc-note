import { resolveWikiLink } from "./lib/wikiLinks";
import { roomRevoked } from "./lib/vault/indexMetadata";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import {
  createFolder,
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
  setFolderParent,
  loadNote,
  type Folder,
  type NoteMeta,
} from "./lib/mistlib";
import { isNarrowScreen, isNewNoteShortcut, newId } from "./lib/util";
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
import { useNoteSelection } from "./hooks/useNoteSelection";
import { useNoteUrlSync } from "./hooks/useNoteUrlSync";
import { useToast } from "./hooks/useToast";
import { usePaperText } from "./hooks/usePaperText";
import { useNarrowScreen } from "./hooks/useNarrowScreen";
import { useStorageProtection } from "./hooks/useStorageProtection";
import { useMarkdownFolder } from "./hooks/useMarkdownFolder";
import { useWindowLayout } from "./hooks/useWindowLayout";
import { NOTE_PANE_IDS, isNotePane, type NotePaneId, type WindowId, type WindowSide } from "./lib/windowLayout";
import { createLocalStore } from "./lib/localStore";
import {
  NOTE_PANES_KEY, closeTab, fileIdOf, fileRef, mergePanes, moveTab, openPanes, paneOf, parseNotePanes, pruneTabs, removePane,
  showDoc, type DocRef, type NotePanes,
} from "./lib/notePanes";
import { addFile, fileKind, getFile, moveFile, removeFile, restoreFile, useNoteFiles, type NoteFile } from "./lib/noteFiles";
import { useNoteIcons } from "./lib/noteIcons";
import { moveFolder, sharedFolderFor, sharedPageOf } from "./lib/folderTree";
import { deleteStudy, studyStore, studyTaskPrefix } from "./lib/study/store";
import type { AiTask } from "./lib/aiTaskQueue";
import { openPeriodic } from "./lib/periodicNotes";
import { answerTaskPrefix, deleteReviews, reviewStore, reviewTaskKey, useReviewScores } from "./lib/score/store";
import { folderSync } from "./lib/folderSync";
import { validRoom } from "./lib/folderRecords";
import { useLlmSettings } from "./hooks/useLlmSettings";
import { useLlmNet } from "./hooks/useLlmNet";
import { useAppSettings, useT } from "./hooks/useAppSettings";
import { Sidebar } from "./components/Sidebar";
import { StorageProtectionOffer } from "./components/StorageProtectionOffer";
import { EditorToolbar } from "./components/EditorToolbar";
import { CalendarView } from "./components/CalendarView";
import { FileTree } from "./components/FileTree";
import { FileViewer, type FileViewerHandle } from "./components/FileViewer";
import { NoteGraph } from "./components/NoteGraph";
import { NotePane, type NotePaneHandle, type NotePaneState } from "./components/NotePane";
import { MarkdownFolderView } from "./components/MarkdownFolderView";
import { PaneFrame } from "./components/PaneFrame";
import { PaperStoryGraph } from "./components/PaperStoryGraph";
import { PaperStudy } from "./components/PaperStudy";
import { ProtectionPopover } from "./components/ProtectionPopover";
import { ScoreReview } from "./components/ScoreReview";
import { SharePopover } from "./components/SharePopover";
import { SimilarNotes } from "./components/SimilarNotes";
import { MeetingShareDialog } from "./components/MeetingShareDialog";
import { Toast } from "./components/Toast";
import { SettingsModal, type SettingsTab } from "./components/SettingsModal";
import { LlmChatPanel } from "./components/LlmChatPanel";
import { ReviewPanel } from "./components/ReviewPanel";
import { WindowShell } from "./components/WindowShell";
import { WorkspaceMenu } from "./components/WorkspaceMenu";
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
const showDatesStore = createLocalStore<boolean>("tc-note:show-dates", raw => raw === true, "value");
const NO_COLLAB: NotePaneState["collab"] = { status: "idle", peers: [], user: { name: "", color: "" } };

function docExists(ref: DocRef): boolean {
  const file = fileIdOf(ref);
  return file ? !!getFile(file) : listNotes().some((note) => note.id === ref);
}

/** Work on a file has no note id; its key names the file instead. */
function isFileTask(task: AiTask, fileId: string): boolean {
  const ref = fileRef(fileId);
  return task.dedupeKey === reviewTaskKey(ref) || !!task.dedupeKey?.startsWith(answerTaskPrefix(ref)) ||
    !!task.dedupeKey?.startsWith(studyTaskPrefix(fileId));
}

function loadNotePanes(): NotePanes {
  try {
    return parseNotePanes(JSON.parse(localStorage.getItem(NOTE_PANES_KEY) ?? "null"), docExists);
  } catch {
    return parseNotePanes(null, docExists);
  }
}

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
  // Kept here so closing its window does not lose the chosen folder.
  const markdownFolder = useMarkdownFolder();
  const storageProtection = useStorageProtection();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchMode, setSearchMode] = useState<"full" | "title" | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [meetingShareDraft, setMeetingShareDraft] = useState<{ noteId: string; title: string; markdown: string } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const { toasts, showToast, dismissToast } = useToast();
  const files = useNoteFiles();
  const icons = useNoteIcons();
  const scores = useReviewScores();
  const showDates = showDatesStore.use();

  // --- note panes -----------------------------------------------------------
  // Each pane edits its own note; everything else follows the selected one.
  const [notePanes, setNotePanes] = useState<NotePanes>(loadNotePanes);
  const panesRef = useRef(notePanes);
  const [paneStates, setPaneStates] = useState<Partial<Record<NotePaneId, NotePaneState>>>({});
  const reportedRefs = useRef(new Map<NotePaneId, DocRef>());
  const handles = useRef(new Map<NotePaneId, NotePaneHandle>());
  const viewers = useRef(new Map<NotePaneId, FileViewerHandle>());
  const openingInTab = useRef(new Set<DocRef>());
  const newNoteOnMount = useRef<{ folderId: string | null; name?: string } | null>(null);

  function updatePanes(next: NotePanes) {
    if (next === panesRef.current) return;
    panesRef.current = next;
    setNotePanes(next);
    try {
      localStorage.setItem(NOTE_PANES_KEY, JSON.stringify(next));
    } catch {
      // Tabs still work for this visit when storage is unavailable.
    }
  }

  function focusPane(id: NotePaneId) {
    if (panesRef.current.focused !== id) updatePanes({ ...panesRef.current, focused: id });
  }

  function handlePaneState(id: NotePaneId, state: NotePaneState) {
    setPaneStates((current) => ({ ...current, [id]: state }));
    // Notes also change from inside a pane (a new note, browser history).
    if (reportedRefs.current.get(id) === state.ref) return;
    reportedRefs.current.set(id, state.ref);
    updatePanes(showDoc(panesRef.current, id, state.ref, openingInTab.current.has(state.ref)));
  }

  function handlePaneHandle(id: NotePaneId, handle: NotePaneHandle | null) {
    if (!handle) {
      handles.current.delete(id);
      reportedRefs.current.delete(id);
      return;
    }
    handles.current.set(id, handle);
    const pending = newNoteOnMount.current;
    newNoteOnMount.current = null;
    if (pending) handle.newNote(pending.folderId, pending.name);
  }

  async function openDoc(ref: DocRef, { newTab = false } = {}): Promise<void> {
    const pane = paneOf(panesRef.current, ref) ?? panesRef.current.focused;
    const handle = handles.current.get(pane);
    if (handle) {
      if (newTab) openingInTab.current.add(ref);
      const opened = await handle.open(ref);
      openingInTab.current.delete(ref);
      if (!opened) return;
    }
    updatePanes({ ...showDoc(panesRef.current, pane, ref, newTab), focused: pane });
    revealNoteRef.current();
  }
  const openDocRef = useRef(openDoc);
  openDocRef.current = openDoc;

  function newNote(folderId: string | null = null, name?: string) {
    const pane = panesRef.current.focused;
    const handle = handles.current.get(pane);
    if (handle) handle.newNote(folderId, name);
    else {
      newNoteOnMount.current = { folderId, name };
      updatePanes({ ...panesRef.current, panes: { ...panesRef.current.panes, [pane]: { tabs: panesRef.current.panes[pane]?.tabs ?? [], active: null } } });
    }
    revealNoteRef.current();
  }

  /** Makes a pane that kept its window show what its tabs now say. */
  function syncPane(id: NotePaneId, before: DocRef | null | undefined) {
    const pane = panesRef.current.panes[id];
    if (!pane) {
      layout.close(id);
      return;
    }
    if (pane.active === before) return;
    const handle = handles.current.get(id);
    if (!pane.active) handle?.newNote(null);
    else void handle?.open(pane.active);
  }

  function closeDoc(ref: DocRef) {
    const id = paneOf(panesRef.current, ref);
    if (!id) return;
    const before = panesRef.current.panes[id]?.active;
    updatePanes(closeTab(panesRef.current, id, ref));
    syncPane(id, before);
  }

  async function dropDoc(ref: DocRef, to: NotePaneId, target: { side: WindowSide } | { index?: number }) {
    const from = paneOf(panesRef.current, ref);
    // The other pane reads the stored note, so finish writing it first.
    if (from && await handles.current.get(from)?.flush() === false) return;
    const state = panesRef.current;
    const free = NOTE_PANE_IDS.find((id) => !state.panes[id] && !layout.isOpen(id));
    if ("side" in target && free) {
      if (from === to && state.panes[to]?.tabs.length === 1) return;
      const before = from && state.panes[from]?.active;
      updatePanes(moveTab(state, ref, free));
      layout.split(to, free, target.side);
      if (from) syncPane(from, before);
      return;
    }
    const before = from && state.panes[from]?.active;
    const shown = state.panes[to]?.active;
    updatePanes(moveTab(state, ref, to, "index" in target ? target.index : undefined));
    if (from && from !== to) syncPane(from, before);
    syncPane(to, shown);
  }

  async function mergePane(from: NotePaneId, into: NotePaneId) {
    if (await handles.current.get(from)?.flush() === false) return;
    const shown = panesRef.current.panes[into]?.active;
    updatePanes(mergePanes(panesRef.current, from, into));
    layout.close(from);
    syncPane(into, shown);
  }

  function closeWindow(id: WindowId) {
    // The last pane keeps its tabs for when its window is opened again.
    if (isNotePane(id) && openPanes(panesRef.current).length > 1) updatePanes(removePane(panesRef.current, id));
    layout.close(id);
  }

  // Panes whose window went away with a layout reset hand their tabs over.
  useEffect(() => {
    if (narrow || layout.understanding) return;
    const open = openPanes(panesRef.current);
    const visible = open.filter((id) => layout.isOpen(id));
    if (!visible.length) return;
    for (const id of open) if (!layout.isOpen(id)) void mergePane(id, visible[0]);
  }, [layout.tree, layout.understanding, narrow]);

  useEffect(() => {
    updatePanes(pruneTabs(panesRef.current, docExists));
  }, [notes, files, notePanes]);

  // Reviews and studies of files that are gone (kept until now so a deletion can be undone).
  useEffect(() => {
    reviewStore.load().then(async (history) => {
      for (const ref of Object.keys(history)) {
        const id = fileIdOf(ref);
        if (id && !getFile(id)) await deleteReviews(ref);
      }
      for (const id of Object.keys(await studyStore.load())) if (!getFile(id)) await deleteStudy(id);
    }).catch((error) => console.warn("Could not clean up reviews", error));
  }, []);

  const focusedPane = narrow ? openPanes(notePanes).includes("note") ? "note" : notePanes.focused : notePanes.focused;
  const current = paneStates[focusedPane];
  const activeId = current?.noteId ?? "";
  const title = current?.title ?? "";
  const content = current?.content ?? "";
  const status = current?.status ?? "";
  const collab = current?.collab ?? NO_COLLAB;
  const activeRef = current?.ref ?? null;
  const activeFile = files.find((file) => file.id === fileIdOf(activeRef));
  const activePdf = activeFile && fileKind(activeFile) === "pdf" ? activeFile : undefined;
  const paper = usePaperText(activePdf?.id ?? null, activePdf?.cid);
  const [paperSelection, setPaperSelection] = useState<{ fileId: string; text: string; page: number | null } | null>(null);
  const [share, setShare] = useState<{ target: { kind: "note" | "folder"; id: string }; anchor: DOMRect } | null>(null);
  const [protectionAnchor, setProtectionAnchor] = useState<DOMRect | null>(null);
  const [graphLinks, setGraphLinks] = useState(false);
  useEffect(() => {
    if (layout.understanding && activeRef && !activePdf) layout.setUnderstanding(null);
  }, [layout.understanding, activeRef, activePdf]);

  useEffect(() => subscribeNoteChanges((change) => {
    if (change.origin === "local" && !change.external) return;
    migrateFolderRooms();
    setNotes(listNotes());
    setFolders(listFolders());
    schedulePublishNoteDocIndex();
  }), []);
  const llmSettings = useLlmSettings();
  const [settingsOpen, setSettingsOpen] = useState(hasPendingVaultLink);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>();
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
  useEffect(() => setMeetingShareDraft(null), [activeId]);

  // Current-state refs for callbacks that outlive a render (toast undo, the
  // []-deps shortcut effect) — their closures must not act on stale state.
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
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
      void openDocRef.current(latest.id);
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
        void openDocRef.current(newest.id);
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

  useNoteUrlSync({
    // The note behind an open file is not what a reload should bring back.
    activeId: activeFile ? "" : activeId,
    notes,
    // A link opened from outside must not take the place of a remembered tab.
    selectNote: (id) => openDoc(id, { newTab: !activeId }),
  });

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
      void openDoc(id);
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

  const searched = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return notes;
    return notes.filter(
      (n) => n.title.toLowerCase().includes(q) || n.preview.toLowerCase().includes(q),
    );
  }, [notes, query]);

  const folderIds = new Set(folders.map((folder) => folder.id));
  const unfiledNotes = searched.filter((n) => n.folderId === null || !folderIds.has(n.folderId));

  // Multi-selection in the sidebar and the file tree, by document ref (the
  // tree also selects files). It lives here,
  // not in Sidebar, because the bulk actions it enables are the same note
  // mutations the single-note handlers above already own.
  const existingDocRefs = useMemo(
    () => new Set([...notes.map((n) => n.id), ...files.map((file) => fileRef(file.id))]),
    [notes, files],
  );
  const noteSelection = useNoteSelection(existingDocRefs, activeRef ?? null);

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

  function handleDeleteFolder(id: string, name: string, e?: JSX.TargetedMouseEvent<HTMLButtonElement>) {
    e?.stopPropagation();
    const folder = folders.find((f) => f.id === id);
    if (!folder || folderRestorePending(folder.roomId)) return;
    const affectedNoteIds = notes.filter((n) => n.folderId === id).map((n) => n.id);
    const childFolders = folders.filter((f) => f.parentId === id);

    const result = deleteFolder(id);
    setFolders(result.folders);
    setNotes(result.notes.sort((a, b) => b.updatedAt - a.updatedAt));

    showToast(t("app.folderDeleted", { name }), () => {
      restoreFolder(folder);
      affectedNoteIds.forEach((noteId) => setNoteFolder(noteId, id));
      childFolders.forEach((child) => setFolderParent(child.id, id));
      setFolders(listFolders());
      setNotes(listNotes());
    });
  }

  function filesIn(refs: string[]): NoteFile[] {
    return files.filter((file) => refs.includes(fileRef(file.id)));
  }

  // One code path for "move note(s) into a folder": the row menu passes a
  // single id, a drag or the bulk bar can pass many. Only a real bulk move
  // announces itself with an undo toast — moving one note by hand is
  // self-evident, and reversible with the same menu that did it.
  function handleBulkMoveFolder(ids: string[], folderId: string | null) {
    if (ids.length === 0) return;
    const previous = notes.filter((n) => ids.includes(n.id)).map((n) => [n.id, n.folderId] as const);
    const movedFiles = filesIn(ids);
    let index = notes;
    for (const [id] of previous) index = setNoteFolder(id, folderId);
    movedFiles.forEach((file) => moveFile(file.id, folderId));
    setNotes(index.slice().sort((a, b) => b.updatedAt - a.updatedAt));
    if (ids.length === 1) return;
    noteSelection.clear();
    showToast(t(movedFiles.length > 0 ? "files.movedMany" : "app.notesMoved", { count: ids.length }), () => {
      previous.forEach(([id, prevFolderId]) => setNoteFolder(id, prevFolderId));
      movedFiles.forEach((file) => moveFile(file.id, file.folderId));
      setNotes(listNotes());
    });
  }

  function handleMoveFolder(id: string, folderId: string | null) {
    handleBulkMoveFolder([id], folderId);
  }

  function handleBulkDelete(ids: string[]) {
    // Capture the metadata before deleting: mistlib never removes the blobs,
    // so undo only has to put these index entries back.
    const metas = notes.filter((n) => ids.includes(n.id));
    const removedFiles = filesIn(ids);
    const count = metas.length + removedFiles.length;
    if (count === 0) return;
    // A page shared on its own takes the folder made for it along.
    const wrappers = folders.filter((folder) => ids.includes(sharedPageOf(folder, notes, folders) ?? ""));
    const shown = openPanes(panesRef.current).flatMap((id) => {
      const active = panesRef.current.panes[id]?.active;
      return active && ids.includes(active) ? [active] : [];
    });
    metas.forEach((meta) => deleteNote(meta.id));
    removedFiles.forEach((file) => removeFile(file.id));
    wrappers.forEach((folder) => deleteFolder(folder.id));
    setNotes(listNotes());
    setFolders(listFolders());
    schedulePublishNoteDocIndex();
    ids.forEach(closeDoc);
    noteSelection.clear();
    const message = count > 1
      ? t(removedFiles.length > 0 ? "files.deletedMany" : "app.notesDeleted", { count })
      : removedFiles.length > 0
        ? t("panes.fileDeleted", { name: removedFiles[0].name })
        : t("app.noteDeleted", { name: metas[0].title || t("pageTitle.placeholder") });
    showToast(message, () => {
      wrappers.forEach((folder) => restoreFolder(folder));
      metas.forEach((meta) => restoreNote(meta));
      removedFiles.forEach(restoreFile);
      setNotes(listNotes());
      setFolders(listFolders());
      schedulePublishNoteDocIndex();
      // Bring back the note the user was reading, unless they have moved on.
      const active = panesRef.current.panes[panesRef.current.focused]?.active;
      if (shown[0] && (!active || !docExists(active))) void openDocRef.current(shown[0]);
    });
  }

  // Leaving a shared folder revokes its room; its last backup goes with it.
  function beforeRevoke(folder: Folder) {
    const { id, roomId } = folder;
    const deleteOldHead = roomId ? prepareDeleteOldFolderHead(roomId) : undefined;
    queueMicrotask(() => {
      if (listFolders().find((f) => f.id === id)?.roomId !== roomId) void deleteOldHead?.();
    });
  }

  function handleFoldersChanged() {
    setFolders(listFolders());
    setNotes(listNotes());
  }

  function handleMoveFolderTo(id: string, parentId: string | null) {
    if (!moveFolder(id, parentId, beforeRevoke)) showToast(t("panes.actionFailed"));
    handleFoldersChanged();
  }

  function handleSetFolderRoom(folderId: string, roomId: string | null) {
    const oldRoom = roomId === null ? folders.find(folder => folder.id === folderId)?.roomId : null;
    // Capture election and the acknowledged head while this room is still joined.
    const deleteOldHead = oldRoom ? prepareDeleteOldFolderHead(oldRoom) : undefined;
    const next = setFolderRoom(folderId, roomId);
    setFolders(next);
    if (oldRoom && next.some(folder => folder.id === folderId && folder.roomId !== oldRoom)) void deleteOldHead?.();
  }

  function handleDelete(id: string, _name: string, e: JSX.TargetedMouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    handleBulkDelete([id]);
  }

  function handleRestoreVersion(markdown: string) {
    handles.current.get(focusedPane)?.restoreVersion(markdown);
    showToast(t("history.restored"));
  }

  function handleRestoreVersionFailed() {
    showToast(t("history.restoreFailed"));
  }

  // Opening or creating a note must end with the note on screen: the sidebar
  // overlays it on narrow screens, and its window can be closed on wide ones.
  function revealNote() {
    if (isNarrowScreen()) setSidebarOpen(false);
    else layout.open(panesRef.current.focused);
  }
  const revealNoteRef = useRef(revealNote);
  revealNoteRef.current = revealNote;

  function handleSelectNote(id: string, options?: { newTab: boolean }) {
    void openDoc(id, options);
  }

  function handleOpenWikiLink(target: string, folderId: string | null) {
    const note = resolveWikiLink(listNotes(), target);
    if (note) handleSelectNote(note.id);
    else newNote(folderId, target);
  }

  function handleNewNote() {
    newNote();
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

  async function handleToday() {
    try {
      const id = await openPeriodic("daily", new Date());
      setNotes(listNotes());
      handleSelectNote(id);
    } catch (error) {
      showToast(t("editorToolbar.status.saveError", { detail: String(error) }));
    }
  }

  // "+" on a folder header: start a note already destined for that folder, and
  // expand the folder so the user sees where it lands once they type.
  function handleNewNoteInFolder(folderId: string) {
    newNote(folderId);
    setExpandedFolders((prev) => new Set(prev).add(folderId));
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

  async function handleImportFiles(selected: File[], folderId: string | null) {
    const imported: DocRef[] = [];
    let failed: string | null = null;
    for (const file of selected) {
      try {
        if (/\.(md|bib)$/i.test(file.name)) {
          const result = await importDocument(file.name, await file.text(), folderId);
          if (result.ok) imported.push(...result.notes.map((note) => note.id));
          else failed = t("import.failed");
        } else {
          imported.push(fileRef((await addFile(file, folderId)).id));
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        failed = reason === "FILE_TOO_LARGE" ? t("blockEditor.fileTooLarge", { name: file.name })
          : reason === "FILE_UNSUPPORTED" ? t("backup.invalidFile") : t("import.failed");
      }
    }
    setNotes(listNotes());
    schedulePublishNoteDocIndex();
    if (failed) showToast(failed);
    if (selected.length === 1 && imported[0]) void openDoc(imported[0]);
  }

  // Appends run one after another so two quotes in a row both land.
  const noteWrites = useRef<Promise<void>>(Promise.resolve());
  function writeNote(noteTitle: string, markdown: string, append: boolean) {
    noteWrites.current = noteWrites.current.then(async () => {
      try {
        const existing = append ? listNotes().find((note) => note.title === noteTitle) : undefined;
        if (existing) {
          const pane = paneOf(panesRef.current, existing.id);
          if (pane && await handles.current.get(pane)?.flush() === false) throw new Error("Note is not saved");
        }
        const stored = existing && listNotes().find((note) => note.id === existing.id);
        const body = stored ? (await loadNote(stored.id)).trimEnd() : "";
        const note = await saveNote(stored?.id ?? newId(), noteTitle, body ? `${body}\n\n${markdown}` : markdown, stored,
          activeFile?.folderId ?? activeMeta?.folderId ?? null);
        setNotes(listNotes());
        schedulePublishNoteDocIndex();
        showToast(tRef.current("panes.saved", { title: noteTitle }), () => {
          void openDocRef.current(note.id, { newTab: true });
        }, "panes.open");
      } catch (error) {
        showToast(tRef.current("editorToolbar.status.saveError", { detail: String(error) }));
      }
    });
  }
  const saveToNote = (noteTitle: string, markdown: string) => writeNote(noteTitle, markdown, false);

  function paperTitle(file: NoteFile): string {
    return file.name.replace(/\.[^.]+$/, "");
  }

  function handleQuote(file: NoteFile, selection: string, page: number | null) {
    const quote = selection.trim().split(/\r?\n/).map((line) => `> ${line}`).join("\n");
    writeNote(t("panes.memoTitle", { title: paperTitle(file) }), page ? `${quote}\n>\n> — p.${page}` : quote, true);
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
    status !== "loading" && !status.startsWith("load-error:");
  function openMeetingShare() {
    if (activeMeta) setMeetingShareDraft({ noteId: activeId, title: title.trim() || activeMeta.title, markdown: content });
  }

  const sidebar = narrow && (
    <Sidebar
      docked={false}
      open={sidebarOpen}
      query={query}
      onQueryChange={setQuery}
      onNewNote={handleNewNote}
      onToday={() => void handleToday()}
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

  function renderNoteHead(state: NotePaneState) {
    if (narrow) return null;
    const meta = notes.find((note) => note.id === state.noteId);
    const shared = !!meta && !!sharedFolderFor(folders, meta.folderId);
    const shareLabel = t("panes.share");
    return (
      <div class="note-head">
        <button
          type="button"
          class={shared ? "icon-btn icon-btn--accent" : "icon-btn"}
          disabled={!meta}
          onClick={(event) => setShare({ target: { kind: "note", id: state.noteId }, anchor: event.currentTarget.getBoundingClientRect() })}
          title={shareLabel}
          aria-label={shareLabel}
          aria-haspopup="dialog"
        >
          <Icon name="share" size={16} />
          {state.collab.peers.length > 0 && <span class="note-head-peers">{state.collab.peers.length}</span>}
        </button>
        <button
          type="button"
          class={showDates ? "icon-btn icon-btn--accent" : "icon-btn"}
          aria-pressed={showDates}
          onClick={() => showDatesStore.set(!showDates)}
          title={t("panes.dates")}
          aria-label={t("panes.dates")}
        >
          <Icon name="clock" size={16} />
        </button>
        {canShareMeeting && state.noteId === activeId && (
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
        {saveStatus(t, state.status, () => handles.current.get(paneOf(panesRef.current, state.ref) ?? focusedPane)?.retrySave())}
      </div>
    );
  }

  function renderFile(pane: NotePaneId, file: NoteFile) {
    return (
      <FileViewer
        key={file.id}
        file={file}
        net={llmNet}
        language={language}
        understanding={layout.understanding}
        onToggleUnderstanding={narrow || fileKind(file) !== "pdf" ? undefined : () => {
          focusPane(pane);
          layout.setUnderstanding(layout.understanding ? null : pane);
        }}
        onAsk={(text, page) => {
          focusPane(pane);
          setPaperSelection({ fileId: file.id, text, page });
          if (narrow) setPanel("chat");
          else layout.open("ai");
        }}
        onQuote={(text, page) => handleQuote(file, text, page)}
        onSaveMarkdown={saveToNote}
        onReady={(handle) => {
          if (handle) viewers.current.set(pane, handle);
          else viewers.current.delete(pane);
        }}
        onError={showToast}
      />
    );
  }

  function docLabel(ref: DocRef, pane: NotePaneId): string {
    const file = getFile(fileIdOf(ref) ?? "");
    if (file) return file.name;
    const live = paneStates[pane]?.noteId === ref ? paneStates[pane]?.title.trim() : "";
    return live || notes.find((note) => note.id === ref)?.title || t("panes.untitled");
  }

  function renderNotePane(id: NotePaneId) {
    const pane = notePanes.panes[id];
    return (
      <PaneFrame
        tabs={(pane?.tabs ?? []).map((ref) => ({ ref, label: docLabel(ref, id), icon: icons[ref] }))}
        active={pane?.active ?? null}
        enabled={!narrow}
        onFocus={() => focusPane(id)}
        onSelect={(ref) => void openDoc(ref)}
        onCloseTab={closeDoc}
        onDropDoc={(ref, target) => void dropDoc(ref, id, target)}
      >
        <NotePane
          id={id}
          focused={focusedPane === id}
          docked={!narrow}
          initialRef={pane?.active ?? null}
          notes={notes}
          setNotes={setNotes}
          folders={folders}
          files={files}
          icon={(noteId) => icons[noteId]}
          showDates={showDates && !narrow}
          onState={handlePaneState}
          onHandle={handlePaneHandle}
          onOpenWikiLink={handleOpenWikiLink}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onOpenSettings={() => {
            setSettingsTab("protection");
            setSettingsOpen(true);
          }}
          onCreateFirstNote={onboardingOpen ? undefined : handleNewNote}
          onImportMarkdown={() => firstNoteImportRef.current?.click()}
          showToast={showToast}
          renderHead={renderNoteHead}
          renderFile={(file) => renderFile(id, file)}
        />
      </PaneFrame>
    );
  }

  // Narrow screens open these as drawers with a close button; on wide screens
  // the window around them has its own.
  function renderChat(onClose?: () => void) {
    if (activePdf && !onClose) {
      return (
        <PaperStudy
          key={activePdf.id}
          net={llmNet}
          language={language}
          fileId={activePdf.id}
          title={paperTitle(activePdf)}
          text={paper.text}
          textError={paper.failed}
          selection={paperSelection?.fileId === activePdf.id ? paperSelection : null}
          onClearSelection={() => setPaperSelection(null)}
          onGoToPage={(page) => viewers.current.get(focusedPane)?.goToPage(page)}
          onSaveToNote={saveToNote}
          expanded={layout.understanding}
        />
      );
    }
    return (
      <LlmChatPanel net={llmNet} noteId={activeId ?? undefined} noteTitle={title} noteText={content} onClose={onClose} />
    );
  }
  function renderReview(onClose?: () => void) {
    if (!onClose) {
      return (
        <ScoreReview
          net={llmNet}
          language={language}
          doc={activePdf
            ? { ref: fileRef(activePdf.id), kind: "pdf", title: paperTitle(activePdf), text: paper.text ?? "", loading: paper.text === null && !paper.failed }
            : activeId && !activeFile ? { ref: activeId, kind: "note", title, text: content } : null}
          onLocateQuote={(quote, page) => (activePdf
            ? viewers.current.get(focusedPane)?.locateQuote(quote, page)
            : handles.current.get(focusedPane)?.locateQuote(quote)) ?? false}
          onSaveToNote={saveToNote}
        />
      );
    }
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
        status={status}
        onClose={onClose}
        onRestore={handleRestoreVersion}
        onRestoreFailed={handleRestoreVersionFailed}
      />
    );
  }

  const windowLabels: Record<WindowId, string> = {
    files: t("window.files"),
    pcfolder: t("pcFolder.title"),
    calendar: t("window.calendar"),
    note: t("window.note"),
    note2: t("window.note"),
    note3: t("window.note"),
    note4: t("window.note"),
    similar: t("window.similar"),
    graph: t("window.graph"),
    ai: t("window.ai"),
    review: t("window.review"),
    history: t("window.history"),
  };

  function renderWindow(id: WindowId) {
    if (isNotePane(id)) return renderNotePane(id);
    if (id === "pcfolder") return <MarkdownFolderView folder={markdownFolder} />;
    if (id === "ai") return renderChat();
    if (id === "review") return renderReview();
    if (id === "history") return renderHistory();
    if (id === "calendar") {
      return (
        <CalendarView
          notes={notes}
          folders={folders}
          activeId={activeId}
          onOpen={handleSelectNote}
          onChanged={handleFoldersChanged}
          onError={(error) => showToast(t("editorToolbar.status.saveError", { detail: String(error) }))}
        />
      );
    }
    if (id === "similar") {
      return (
        <SimilarNotes
          noteId={activeFile ? null : activeId || null}
          title={title}
          content={content}
          notes={notes}
          folders={folders}
          icons={icons}
          onOpen={handleSelectNote}
        />
      );
    }
    if (id === "graph") {
      const links = !activePdf || graphLinks;
      const graph = links
        ? <NoteGraph activeId={activeId || null} notes={notes} folders={folders} icons={icons} onOpen={handleSelectNote} />
        : (
          <PaperStoryGraph
            fileId={activePdf.id}
            title={paperTitle(activePdf)}
            onGoToPage={(page) => viewers.current.get(focusedPane)?.goToPage(page)}
          />
        );
      if (!activePdf) return graph;
      return (
        <div class="graph-pane">
          <div class="graph-pane-tabs" role="group">
            <button type="button" aria-pressed={!links} onClick={() => setGraphLinks(false)}>{t("panes.understanding")}</button>
            <button type="button" aria-pressed={links} onClick={() => setGraphLinks(true)}>{t("panes.links")}</button>
          </div>
          {graph}
        </div>
      );
    }
    return (
      <FileTree
        notes={notes}
        folders={folders}
        files={files}
        icons={icons}
        activeRef={activeRef}
        scores={scores}
        selection={noteSelection}
        query={query}
        onQueryChange={setQuery}
        searchInputRef={searchInputRef}
        onFullSearch={() => setSearchMode("full")}
        onOpen={(ref, options) => {
          // An open share panel follows the page picked here.
          setShare((current) => current && (fileIdOf(ref) ? null : { ...current, target: { kind: "note", id: ref } }));
          void openDoc(ref, options);
        }}
        onNewNote={(folderId) => newNote(folderId)}
        onImport={(selected, folderId) => void handleImportFiles(selected, folderId)}
        onShare={(target, anchor) => setShare({ target, anchor })}
        onMoveDocs={handleBulkMoveFolder}
        onDeleteDocs={handleBulkDelete}
        onDeleteFolder={(folderId) => handleDeleteFolder(folderId, folders.find((folder) => folder.id === folderId)?.name ?? "")}
        onMoveFolder={handleMoveFolderTo}
        onFoldersChanged={handleFoldersChanged}
        onDownloadFailed={() => showToast(t("panes.actionFailed"))}
      />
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
              status={status}
              onRetrySave={() => handles.current.get(focusedPane)?.retrySave()}
              activeId={activeId}
              collabStatus={activeFolder?.shared ? collab.status : "idle"}
              collabRoomId={activeFolder?.shared ? folderRoomId : null}
              collabRoomSource={activeFolder ? "folder" : null}
              collabPeers={collab.peers}
              collabUser={collab.user}
              onCollabShare={handleCollabShare}
              onCollabLeave={handleCollabLeave}
              onCollabJoinById={handleCollabJoinById}
              onCollabUpdateUser={(user) => handles.current.get(focusedPane)?.updateUser(user)}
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

            <StorageProtectionOffer hasSaved={current?.hasSaved ?? false} />

            {renderNotePane(focusedPane)}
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
              onProtect={setProtectionAnchor}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}
          render={renderWindow}
          selected={openPanes(notePanes).length > 1 ? focusedPane : null}
          onClose={closeWindow}
          onMerge={(from, into) => void mergePane(from, into)}
        />
      )}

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

      {share && (
        <SharePopover
          target={share.target}
          anchor={share.anchor}
          notes={notes}
          folders={folders}
          onRetarget={(target) => setShare({ ...share, target })}
          onClose={() => setShare(null)}
          onChanged={handleFoldersChanged}
          onStopFailed={() => showToast(t("panes.actionFailed"))}
          beforeRevoke={beforeRevoke}
          user={collab.user}
          onUpdateUser={(user) => handles.current.get(focusedPane)?.updateUser(user)}
          peers={collab.peers}
        />
      )}
      {protectionAnchor && (
        <ProtectionPopover anchor={protectionAnchor} onClose={() => setProtectionAnchor(null)} showToast={showToast} />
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
          const file = files.find((item) => isFileTask(task, item.id));
          if (file) void openDoc(fileRef(file.id));
          else if (task.noteId && task.noteId !== activeId && notes.some((n) => n.id === task.noteId)) {
            handleSelectNote(task.noteId);
          }
          const target = task.kind === "review" ? "review" : task.kind === "chat" || task.kind === "study" ? "chat" : null;
          if (!target) return;
          if (narrow) setPanel(target);
          else layout.open(target === "chat" ? "ai" : "review");
        }}
        isShown={(task) => !narrow && (activeFile ? isFileTask(task, activeFile.id) : task.noteId === activeId) &&
          (((task.kind === "chat" || task.kind === "study") && isWindowVisible("ai")) ||
            (task.kind === "review" && isWindowVisible("review")))}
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
          initialTab={settingsTab}
          onClose={() => {
            setSettingsOpen(false);
            setSettingsTab(undefined);
          }}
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
