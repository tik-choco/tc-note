import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren, JSX } from "preact";
import { listNotes, type Folder, type NoteMeta } from "../lib/mistlib";
import { extractOutline } from "../lib/outline";
import { joinBlocks, splitBlocks } from "../lib/blocks";
import { collectBibliography } from "../lib/bibtex";
import { isImeComposing, isOutsideNoteBody } from "../lib/util";
import { spliceBlocks } from "../lib/blockDiff";
import { createBlockActions, pendingBlockCaret } from "../lib/blockActions";
import {
  rangeText,
  readCrossBlockSelection,
  replaceBlocks,
  replaceRange,
  undoRangeEdit,
  type BlockRange,
  type RangeEdit,
} from "../lib/rangeSelection";
import { dateTone, shortDate } from "../lib/blockDates";
import { selectQuote } from "../lib/noteQuote";
import { setNoteIcon } from "../lib/noteIcons";
import { fileRef, fileIdOf, type DocRef } from "../lib/notePanes";
import type { NoteFile } from "../lib/noteFiles";
import type { NotePaneId } from "../lib/windowLayout";
import { useBlockDates } from "../hooks/useBlockDates";
import { useCollab } from "../hooks/useCollab";
import { useAppSettings, useT } from "../hooks/useAppSettings";
import { useNoteSession } from "../hooks/useNoteSession";
import { BlockEditor } from "./BlockEditor";
import { IconPicker } from "./IconPicker";
import { NoteLoadFailure } from "./NoteLoadFailure";
import { NoteWorkspace } from "./NoteWorkspace";

/** What the rest of the app shows about the note open in a pane. */
export interface NotePaneState {
  /** What the pane displays: its note, or a file laid over it. */
  ref: DocRef;
  noteId: string;
  title: string;
  content: string;
  status: string;
  hasSaved: boolean;
  collab: Pick<ReturnType<typeof useCollab>, "status" | "peers" | "user">;
}

export interface NotePaneHandle {
  /** Resolves false when the note could not be opened (or the current one saved). */
  open: (ref: DocRef) => Promise<boolean>;
  newNote: (folderId: string | null, name?: string) => void;
  flush: () => Promise<boolean>;
  retrySave: () => void;
  restoreVersion: (markdown: string) => void;
  locateQuote: (quote: string) => boolean;
  updateUser: ReturnType<typeof useCollab>["updateUser"];
}

// A pane that closes saves on its way out; one opening the same note waits for it.
let closing: Promise<unknown> = Promise.resolve();

export function NotePane(props: {
  id: NotePaneId;
  focused: boolean;
  docked: boolean;
  /** Tab to open first, or null for a new note. */
  initialRef: DocRef | null;
  notes: NoteMeta[];
  setNotes: (notes: NoteMeta[]) => void;
  folders: Folder[];
  files: NoteFile[];
  icon: (noteId: string) => string | undefined;
  showDates: boolean;
  onState: (id: NotePaneId, state: NotePaneState) => void;
  onHandle: (id: NotePaneId, handle: NotePaneHandle | null) => void;
  onOpenWikiLink: (target: string, folderId: string | null) => void;
  onOpenShortcuts: () => void;
  onOpenSettings: () => void;
  onCreateFirstNote?: () => void;
  onImportMarkdown: () => void;
  showToast: (text: string, undo?: () => void) => void;
  renderHead: (state: NotePaneState) => ComponentChildren;
  renderFile: (file: NoteFile) => ComponentChildren;
}) {
  const { id: paneId, focused, notes, folders, showToast } = props;
  const t = useT();
  const { language } = useAppSettings();
  const rootRef = useRef<HTMLDivElement>(null);
  const session = useNoteSession(notes, props.setNotes, () => showToast(t("wiki.updateFailed")));
  const { activeId, title, content, blocksSnapshot, activeBlockIndex, setActiveBlockIndex } = session;
  const [fileId, setFileId] = useState<string | null>(() => fileIdOf(props.initialRef));
  const file = props.files.find((item) => item.id === fileId);
  const [restoring, setRestoring] = useState(props.initialRef !== null && fileId === null);

  // Current-state refs for callbacks that outlive a render (toast undo) —
  // their closures must not act on stale state.
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const blocksSnapshotRef = useRef(blocksSnapshot);
  blocksSnapshotRef.current = blocksSnapshot;

  const activeMeta = notes.find((n) => n.id === activeId);
  const activeFolder = activeMeta?.folderId ? folders.find((f) => f.id === activeMeta.folderId) : undefined;
  const collab = useCollab({
    title,
    blocksSnapshot,
    setTitle: session.setTitle,
    setBlocksSnapshot: session.setBlocksSnapshot,
    setContent: session.setContent,
    activeBlockIndex,
    setActiveBlockIndex,
    noteId: activeId,
    folderRoomId: activeFolder?.roomId ?? null,
    onRemoteBlocks: followSelection,
  });

  // Block selection (Cmd/Ctrl+A, Shift+Click, copy/cut/delete). `selectionAnchorRef`
  // is the block a shift-click range is measured from — the last block that was
  // either active for editing or the target of a plain click.
  const [selectedBlocks, setSelectedBlocks] = useState<Set<number>>(new Set());
  const selectedBlocksRef = useRef(selectedBlocks);
  selectedBlocksRef.current = selectedBlocks;
  const selectionAnchorRef = useRef<number | null>(null);
  // The moving end of a keyboard (Shift+Arrow) block-range selection — the
  // block the range currently extends *to*, measured from selectionAnchorRef.
  const selectionFocusRef = useRef<number | null>(null);

  const outline = useMemo(() => extractOutline(content), [content]);
  // Note-wide citekey -> entry map, collected from every ```bibtex block in
  // the note (see collectBibliography) -- threaded down to each Block so a
  // "@key" mention anywhere becomes a hoverable reference when its entry
  // exists, regardless of which block defines it.
  const bibliography = useMemo(() => collectBibliography(blocksSnapshot), [blocksSnapshot]);
  const wikiTitles = useMemo(() => notes.map((note) => note.title), [notes]);

  const blockActions = createBlockActions({
    content,
    blocksSnapshot,
    activeBlockIndex,
    setBlocksSnapshot: session.setBlocksSnapshot,
    setContent: session.setContent,
    setActiveBlockIndex,
    isPeerEditing: collab.isPeerEditing,
    hasLivePeers: collab.hasLivePeers,
  });

  // Keeps the selection on the same blocks when a peer adds or removes others.
  // Reads refs only: several updates can arrive before the next render.
  function followSelection(follow: (index: number) => number | null) {
    const anchor = selectionAnchorRef.current;
    const focus = selectionFocusRef.current;
    selectionAnchorRef.current = anchor === null ? null : follow(anchor);
    selectionFocusRef.current = focus === null ? null : follow(focus);
    if (selectedBlocksRef.current.size === 0) return;
    const kept = Array.from(selectedBlocksRef.current, follow).filter((index) => index !== null);
    if (kept.length > 0) {
      // An end that was removed moves to the nearest block still selected.
      const forward = (anchor ?? 0) <= (focus ?? 0);
      const ends = [Math.min(...kept), Math.max(...kept)];
      selectionAnchorRef.current ??= ends[forward ? 0 : 1];
      selectionFocusRef.current ??= ends[forward ? 1 : 0];
    }
    selectedBlocksRef.current = new Set(kept);
    setSelectedBlocks(selectedBlocksRef.current);
  }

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

  // Applies a delete or paste over a selection that covered the blocks `removed`.
  function applyRangeEdit(result: RangeEdit, removed: number[]) {
    const noteId = activeId;
    const before = blocksSnapshot;
    session.setBlocksSnapshot(result.blocks);
    session.setContent(joinBlocks(result.blocks));
    window.getSelection()?.removeAllRanges();
    editBlockAt(result.activeIndex, result.caret);
    showToast(t("app.blocksDeleted", { count: removed.length }), () => {
      if (activeIdRef.current !== noteId) return;
      const restored = undoRangeEdit(blocksSnapshotRef.current, before, result.blocks, removed);
      setActiveBlockIndex(null);
      session.setBlocksSnapshot(restored);
      session.setContent(joinBlocks(restored));
    });
  }

  function applyTextRangeEdit(range: BlockRange, insert?: string) {
    const count = range.end.index - range.start.index + 1;
    applyRangeEdit(replaceRange(blocksSnapshot, range, insert), Array.from({ length: count }, (_, i) => range.start.index + i));
  }

  function crossBlockSelection() {
    const editor = rootRef.current?.querySelector<HTMLElement>(".block-editor");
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
      const restored = removed.reduce(
        (blocks, [index, block]) => spliceBlocks(blocks, index, 0, block), blocksSnapshotRef.current);
      session.setBlocksSnapshot(restored);
      session.setContent(joinBlocks(restored));
    });
  }

  // Selection shortcuts, active only while no block is being edited (plain
  // Cmd/Ctrl+A while editing selects text natively; escalation to block
  // selection is handled inside Block.tsx's own keydown).
  // A layout effect, so that a key right after a peer's change is not handled
  // with the blocks from before it, which would undo that change.
  useLayoutEffect(() => {
    // The keyboard belongs to the selected pane only.
    if (!focused || file) return;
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
        applyTextRangeEdit(range);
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
        // The text is taken before this returns. Deleting only once it is
        // copied would undo what a peer changed in the meantime.
        void copySelectedBlocksToClipboard();
        deleteSelectedBlocks();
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
        applyTextRangeEdit(range);
      }
    }
    function onPaste(e: ClipboardEvent) {
      if (activeBlockIndex !== null || isOutsideNoteBody(e.target)) return;
      const text = e.clipboardData?.getData("text/plain");
      if (!text) return;
      if (selectedBlocks.size > 0) {
        e.preventDefault();
        const indices = Array.from(selectedBlocks).sort((a, b) => a - b);
        applyRangeEdit(replaceBlocks(blocksSnapshot, indices, text), indices);
        return;
      }
      const range = crossBlockSelection();
      if (!range) return;
      e.preventDefault();
      applyTextRangeEdit(range, text);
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
  }, [focused, file, selectedBlocks, activeBlockIndex, blocksSnapshot, activeId, t]);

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

  const dates = useBlockDates(activeId, blocksSnapshot, props.showDates && !file);
  const blockMarks = useMemo(() => {
    if (!dates) return null;
    const now = Date.now();
    return dates.map((at) => ({ tone: dateTone(at, now), label: shortDate(at, now, language) }));
  }, [dates, language]);

  // --- what the app sees of this pane --------------------------------------
  const state: NotePaneState = {
    ref: file ? fileRef(file.id) : activeId,
    noteId: activeId, title, content,
    // The explanation above the note already says why it did not load.
    status: session.loadFailure && session.status.startsWith("load-error:") ? "" : session.status, hasSaved: session.hasSaved,
    collab: { status: collab.status, peers: collab.peers, user: collab.user },
  };
  const { onState, onHandle } = props;
  useEffect(() => {
    if (!restoring) onState(paneId, state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoring, state.ref, activeId, title, content, state.status, session.hasSaved, collab.status, collab.peers, collab.user]);

  // The handle outlives renders, so it reaches the session through a ref.
  const live = useRef({ session, collab, blockCount: 0, highlight });
  live.current = { session, collab, blockCount: blocksSnapshot.length, highlight };
  useEffect(() => {
    let mounted = true;
    onHandle(paneId, {
      async open(ref) {
        const next = fileIdOf(ref);
        if (next) {
          setFileId(next);
          return true;
        }
        const opened = await live.current.session.openNote(ref);
        if (opened) setFileId(null);
        return opened;
      },
      newNote(folderId, name) {
        setFileId(null);
        void live.current.session.startNewNote(folderId, name);
      },
      flush: () => live.current.session.flush(),
      retrySave: () => live.current.session.retrySave(),
      restoreVersion(markdown) {
        live.current.session.setBlocksSnapshot(splitBlocks(markdown));
        live.current.session.setContent(markdown);
      },
      locateQuote: (quote) => live.current.highlight(quote),
      updateUser: (user) => live.current.collab.updateUser(user),
    });
    const { initialRef } = props;
    if (initialRef && !fileIdOf(initialRef)) {
      void closing.then(async () => {
        if (mounted && listNotes().some((note) => note.id === initialRef)) await live.current.session.openNote(initialRef);
        if (mounted) setRestoring(false);
      });
    }
    return () => {
      mounted = false;
      onHandle(paneId, null);
      closing = Promise.all([closing, live.current.session.flush()]);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function highlight(quote: string): boolean {
    const editor = rootRef.current?.querySelector<HTMLElement>(".block-editor");
    if (!editor || file) return false;
    // A block being typed in shows its source; put it back to text first.
    setActiveBlockIndex(null);
    clearBlockSelection();
    requestAnimationFrame(() => selectQuote(editor, quote));
    return true;
  }

  const titleIcon = activeMeta && (
    <IconPicker icon={props.icon(activeId)} onPick={(icon) => setNoteIcon(activeId, icon)} />
  );

  return (
    <div class={`note-pane${file ? " note-pane--file" : ""}`} ref={rootRef}>
      <div class="note-pane-doc" hidden={!!file}>
        {props.renderHead(state)}
        {session.loadFailure && (
          <NoteLoadFailure
            failure={session.loadFailure}
            retrying={session.status === "loading"}
            onRetry={() => void session.selectNote(session.loadFailure!.id)}
            onOpenSettings={props.onOpenSettings}
            onClose={session.closeLoadFailure}
            t={t}
          />
        )}
        <NoteWorkspace
          docked={props.docked}
          notes={notes}
          activeMeta={activeMeta}
          outline={outline}
          markdownChars={content.length}
          collabPeers={collab.peers}
          onJump={blockActions.jumpToOffset}
          onCanvasClick={handleCanvasClick}
          onOpenShortcuts={props.onOpenShortcuts}
          onCreateFirstNote={props.onCreateFirstNote}
          onImportMarkdown={props.onImportMarkdown}
          t={t}
        >
          <BlockEditor
            titleInputRef={session.titleInputRef}
            title={title}
            onTitleChange={session.setTitle}
            blocks={blocksSnapshot}
            blockIds={collab.blockIds}
            anchorBlock={collab.anchorBlock}
            releaseAnchor={collab.releaseAnchor}
            activeBlockIndex={activeBlockIndex}
            onActivate={handleActivateBlock}
            onEnterBody={handleEnterBody}
            onChange={blockActions.updateBlock}
            onDeactivate={blockActions.deactivateBlock}
            onAddBlock={blockActions.addBlockAtEnd}
            onSplit={blockActions.splitBlockAtCursor}
            onMergeIntoPrevious={blockActions.mergeIntoPrevious}
            onMergeNext={blockActions.mergeNext}
            onIndentIntoPrevious={blockActions.indentIntoPrevious}
            onSelectRange={selectBlockRange}
            onInsertAfter={blockActions.insertBlockAfter}
            onInsertBlocksAfter={blockActions.insertBlocksAfter}
            onFileTooLarge={(name) => showToast(t("blockEditor.fileTooLarge", { name }))}
            onFilesNotInserted={() => showToast(t("blockEditor.filesNotInserted"))}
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
            onOpenWikiLink={(target) => props.onOpenWikiLink(target, activeMeta?.folderId ?? null)}
            titleIcon={titleIcon}
            blockMarks={blockMarks}
          />
        </NoteWorkspace>
      </div>
      {file && props.renderFile(file)}
    </div>
  );
}
