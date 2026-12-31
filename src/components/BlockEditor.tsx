import type { Ref } from "preact";
import type { ComponentChildren, JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import type { PastePayload } from "../lib/blocks";
import { anchorIndex, insertionIndex, type BlockAnchor } from "../lib/blockDiff";
import type { BibtexEntry } from "../lib/bibtex";
import { fileToMarkdown, renameGenericClipboardImage } from "../lib/files";
import { syncDroppedFileToTcStorage } from "../lib/storageDriveInbox";
import { Block } from "./Block";
import { Icon } from "./Icon";
import { InsertMenu } from "./InsertMenu";
import { PageTitle } from "./PageTitle";
import type { PeerInfo } from "../lib/collab";
import { useT } from "../hooks/useAppSettings";

// Where a dragged block would land if dropped on the row currently under the
// pointer — "before"/"after" this row, per which half of its height the
// pointer is over. Drawn as a thin accent line on that edge of the row.
type DropIndicator = { index: number; position: "before" | "after" } | null;

// How long an image-paste embed (resize + base64-encode, see
// handleImagePaste below) can run before it's worth telling the user
// something's happening — most screenshots resolve well under this, so the
// toast only appears for genuinely large/slow ones.
const IMAGE_PASTE_PROCESSING_DELAY_MS = 400;

export function BlockEditor(props: {
  wikiTitles?: readonly string[];
  onOpenWikiLink?: (title: string) => void;
  /** Icon control shown to the left of the title. */
  titleIcon?: ComponentChildren;
  /** When each block was last edited, parallel to `blocks`. */
  blockMarks?: readonly { tone: string; label: string | null }[] | null;
  titleInputRef: Ref<HTMLInputElement>;
  title: string;
  onTitleChange: (title: string) => void;
  blocks: string[];
  /** Stable per-block ids parallel to `blocks`, from useCollab — used as row keys so a
   *  remote insert/delete (which shifts indices) doesn't remount/mismap the focused block. */
  blockIds?: string[];
  /** Remembers a block across a drag or a file conversion (see useCollab). */
  anchorBlock: (index: number) => BlockAnchor;
  releaseAnchor: (anchor: BlockAnchor) => void;
  activeBlockIndex: number | null;
  onActivate: (index: number) => void;
  /** Enter / ArrowDown from the title — put the caret at the top of the body. */
  onEnterBody: () => void;
  onChange: (index: number, value: string) => void;
  onDeactivate: (options?: { skipPrune?: boolean }) => void;
  onAddBlock: () => void;
  onSplit: (index: number, cursor: number, paste?: PastePayload) => void;
  onMergeIntoPrevious: (index: number) => void;
  onMergeNext: (index: number) => void;
  onIndentIntoPrevious: (index: number, caret: number) => void;
  onInsertAfter: (index: number, scaffold: string, focus: boolean) => void;
  onInsertBlocksAfter: (index: number, scaffolds: string[], focus: boolean, fillEmpty?: boolean) => void;
  /** A dropped file was too large to embed inline (see lib/files.ts) — surfaced as a toast. */
  onFileTooLarge: (name: string) => void;
  /** Dropped or pasted files were not inserted: their note was closed while
   *  they were being converted. */
  onFilesNotInserted: () => void;
  /** A pasted image (Ctrl+V of a screenshot) is being resized/encoded and is
   *  taking a while — surfaced as a toast (imagePaste.processing). Optional:
   *  the paste still completes without it, just silently. */
  onImagePasteProcessing?: () => void;
  /** A pasted image failed to embed (e.g. a FileReader error) — surfaced as
   *  a toast (imagePaste.failed). */
  onImagePasteFailed?: () => void;
  /** A pasted image was too large to embed even after downscaling —
   *  surfaced as a toast (imagePaste.tooLarge). Falls back to onFileTooLarge
   *  if not wired, so the failure is never silent. */
  onImagePasteTooLarge?: (name: string) => void;
  onEscalateSelectAll: () => void;
  onExtendBlockSelection: (index: number, direction: 1 | -1) => void;
  /** Arrow keys past a block's edge — move the caret into the adjacent
   *  block (or the title). False when there is nowhere to go. */
  onNavigateBlock: (index: number, direction: 1 | -1, column: number, x?: number) => boolean;
  selectedBlocks: Set<number>;
  onShiftSelectBlock: (index: number) => void;
  /** A mouse drag that left the block being edited selects whole blocks. */
  onSelectRange: (anchor: number, focus: number) => void;
  onClearSelection: () => void;
  onReorder: (from: number, to: number) => void;
  collabPeers?: PeerInfo[];
  /** Known citekey -> entry map for the whole note (see collectBibliography),
   *  passed straight through to every Block for "@key" linkification. */
  bibliography?: Map<string, BibtexEntry>;
}) {
  const {
    titleInputRef,
    title,
    onTitleChange,
    blocks,
    blockIds = [],
    activeBlockIndex,
    onActivate,
    onChange,
    onDeactivate,
    onAddBlock,
    onSplit,
    onMergeIntoPrevious,
    onInsertAfter,
    onFileTooLarge,
    onImagePasteProcessing,
    onImagePasteFailed,
    onImagePasteTooLarge,
    onEscalateSelectAll,
    onExtendBlockSelection,
    onNavigateBlock,
    selectedBlocks,
    onShiftSelectBlock,
    onClearSelection,
    onReorder,
    collabPeers = [],
    bibliography,
  } = props;
  const t = useT();
  // For what finishes after a wait: by then the props of the render it began in
  // are old, and writing with them would undo every change made since.
  const latest = useRef(props);
  latest.current = props;
  // The block being dragged. `data` is what the drag carries, to tell it from
  // text dragged in from elsewhere.
  const dragged = useRef<{ data: string; anchor: BlockAnchor } | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator>(null);
  // The last block, when empty, already invites typing (either as the
  // "クリックして入力を開始..." placeholder or an active textarea) — showing
  // the add-block prompt right below it too is a redundant, odd-looking gap.
  // Likewise while any block is being edited: Enter already creates the next
  // block, and having the prompt pop in mid-typing is distracting.
  const lastBlockEmpty = blocks.length > 0 && blocks[blocks.length - 1].trim() === "";
  const editing = activeBlockIndex !== null;

  // Each block is its own editor, so a mouse drag cannot extend its text
  // selection into a neighbour. Once such a drag reaches another row, select
  // the blocks it covers instead. The first is kept by id: a peer may add or
  // remove blocks above it during the drag.
  const dragSelect = useRef<{ from: string; escalated: boolean } | null>(null);
  const suppressClick = useRef(false);

  function handleRowMouseDown(e: JSX.TargetedMouseEvent<HTMLDivElement>, index: number) {
    if (e.button !== 0 || e.shiftKey || !(e.target as HTMLElement).closest(".block-cm")) return;
    dragSelect.current = { from: blockIds[index], escalated: false };
    window.addEventListener("mouseup", () => {
      dragSelect.current = null;
      // The click of this drag, if any, fires before the timeout.
      setTimeout(() => (suppressClick.current = false), 0);
    }, { once: true });
  }

  function handleRowMouseMove(e: JSX.TargetedMouseEvent<HTMLDivElement>, index: number) {
    const drag = dragSelect.current;
    if (!drag || !(e.buttons & 1)) return;
    const from = blockIds.indexOf(drag.from);
    if (from < 0 || (!drag.escalated && index === from)) return;
    drag.escalated = true;
    suppressClick.current = true;
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    props.onSelectRange(from, index);
  }

  // The click that ends such a drag must not clear the selection or start a
  // new block.
  function handleEditorClickCapture(e: JSX.TargetedMouseEvent<HTMLDivElement>) {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    e.preventDefault();
    e.stopPropagation();
  }

  function handleRowClickCapture(e: JSX.TargetedMouseEvent<HTMLDivElement>, index: number) {
    // Shift+click inside an editable control (the active block's textarea, a
    // table cell) is the native "extend text selection" gesture — leave it
    // alone. Only shift+click on the rendered block itself means "select this
    // range of blocks".
    if ((e.target as HTMLElement).closest("textarea, input, [contenteditable]")) return;
    if (e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      onShiftSelectBlock(index);
    } else if (selectedBlocks.size > 0) {
      onClearSelection();
    }
  }

  // Which half of the row (under the current pointer position) a drop would
  // land on — determines "insert before" vs "insert after" this row.
  function dropPositionFor(e: JSX.TargetedDragEvent<HTMLDivElement>): "before" | "after" {
    const rect = e.currentTarget.getBoundingClientRect();
    return e.clientY < rect.top + rect.height / 2 ? "before" : "after";
  }

  function handleDragStart(e: JSX.TargetedDragEvent<HTMLButtonElement>, index: number) {
    endDrag();
    dragged.current = { data: String(index), anchor: props.anchorBlock(index) };
    e.dataTransfer?.setData("text/plain", dragged.current.data);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    // A stale multi-block selection highlight shouldn't linger during a drag.
    onClearSelection();
  }

  function endDrag() {
    if (dragged.current) props.releaseAnchor(dragged.current.anchor);
    dragged.current = null;
  }

  function handleRowDragOver(e: JSX.TargetedDragEvent<HTMLDivElement>, index: number) {
    e.preventDefault();
    const isFiles = e.dataTransfer?.types.includes("Files");
    if (e.dataTransfer) e.dataTransfer.dropEffect = isFiles ? "copy" : "move";
    const position = dropPositionFor(e);
    setDropIndicator((prev) => (prev && prev.index === index && prev.position === position ? prev : { index, position }));
  }

  function handleRowDragLeave(e: JSX.TargetedDragEvent<HTMLDivElement>, index: number) {
    // Child elements firing their own dragleave shouldn't clear the
    // indicator while the pointer is still within this row.
    const related = e.relatedTarget as Node | null;
    if (related && e.currentTarget.contains(related)) return;
    setDropIndicator((prev) => (prev && prev.index === index ? null : prev));
  }

  // Shared core of the drop and paste image-embed paths: encodes each file
  // to a markdown scaffold (resizing images that are too big to embed
  // inline — see lib/imageResize.ts, invoked inside fileToMarkdown) and
  // splices the successful ones in `position` the block at `index`, wherever
  // that block is by then, with the same insert-blocks action the "+" menu
  // uses. A file that's still too large after resizing reports via
  // `onTooLarge` instead of being inserted. Kept as one function (rather than
  // duplicated per caller) so a pasted image and a dropped image always end up
  // in exactly the same state.
  async function embedFiles(files: File[], index: number, position: "before" | "after", onTooLarge: (name: string) => void) {
    const anchor = props.anchorBlock(index);
    try {
      const results = await Promise.all(files.map(fileToMarkdown));
      const scaffolds: string[] = [];
      for (const result of results) {
        if ("tooLarge" in result) onTooLarge(result.name);
        else scaffolds.push(result.markdown);
      }
      if (scaffolds.length === 0) return;
      const { blockIds: ids = [], onInsertBlocksAfter, onFilesNotInserted } = latest.current;
      if (anchor.ids.length === 0) return onFilesNotInserted();
      const after = insertionIndex(anchor, position, ids);
      // A predecessor used to locate the insertion point may belong to a peer.
      // Only fill the original target if it was already empty at the start.
      const fillEmpty = blocks[index]?.trim() === "" && ids[after] === anchor.ids.at(-1);
      onInsertBlocksAfter(after, scaffolds, false, fillEmpty);
    } finally {
      props.releaseAnchor(anchor);
    }
  }

  // Dropped files are embedded as data-URL markdown and spliced in as new
  // blocks next to the row at `index` (see embedFiles above). Separately (and
  // independent of the note-embed size cap), each file is also mirrored
  // into tc-storage's drive on a best-effort basis, published via the shared
  // bus rather than written to tc-storage's own storage directly — see
  // storageDriveInbox.ts for why that needs its own encrypted-upload step
  // rather than just writing the same markdown/data-URL there too.
  async function insertDroppedFiles(files: FileList, index: number, position: "before" | "after") {
    const fileList = Array.from(files);
    await embedFiles(fileList, index, position, onFileTooLarge);
    for (const file of fileList) void syncDroppedFileToTcStorage(file);
  }

  // Ctrl+V of a screenshot (see LivePreviewEditor's handlePaste) lands here
  // with the raw clipboard File, `index` being the block that was active
  // when the paste happened. Reuses embedFiles — the exact same pipeline a
  // drop uses — just anchored at the active block instead of the row under
  // the pointer, so a pasted image and a dropped image end up in exactly the
  // same state. The paste path gets its own toast copy (imagePaste.*,
  // distinct from the drop path's blockEditor.fileTooLarge) via the
  // onImagePaste* props; onImagePasteTooLarge falls back to onFileTooLarge
  // so the failure is never silently dropped if the former isn't wired.
  async function handleImagePaste(index: number, file: File) {
    let settled = false;
    const timer = onImagePasteProcessing
      ? setTimeout(() => {
          if (!settled) onImagePasteProcessing();
        }, IMAGE_PASTE_PROCESSING_DELAY_MS)
      : undefined;
    try {
      const named = renameGenericClipboardImage(file);
      await embedFiles([named], index, "after", onImagePasteTooLarge ?? onFileTooLarge);
      void syncDroppedFileToTcStorage(named);
    } catch {
      onImagePasteFailed?.();
    } finally {
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  function handleRowDrop(e: JSX.TargetedDragEvent<HTMLDivElement>, index: number) {
    e.preventDefault();
    const position = dropPositionFor(e);
    setDropIndicator(null);
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      e.stopPropagation();
      void insertDroppedFiles(files, index, position);
      return;
    }
    const raw = e.dataTransfer?.getData("text/plain");
    if (!dragged.current || raw !== dragged.current.data) return;
    const from = anchorIndex(dragged.current.anchor, blockIds);
    endDrag();
    // The peer removed it during the drag.
    if (from < 0) return;
    const target = position === "after" ? index + 1 : index;
    onReorder(from, target);
  }

  // Fallback for a file dropped somewhere in the editor that isn't over a
  // specific row (the title, the padding around rows) — just appends at the
  // end rather than rejecting the drop outright.
  function handleEditorDragOver(e: JSX.TargetedDragEvent<HTMLDivElement>) {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }

  function handleEditorDrop(e: JSX.TargetedDragEvent<HTMLDivElement>) {
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    e.preventDefault();
    void insertDroppedFiles(files, blocks.length - 1, "after");
  }

  return (
    <div class="block-editor" onDragOver={handleEditorDragOver} onDrop={handleEditorDrop} onClickCapture={handleEditorClickCapture}>
      <div class="page-title-row">
        {props.titleIcon}
        <PageTitle
          titleInputRef={titleInputRef}
          title={title}
          onTitleChange={onTitleChange}
          onEnter={props.onEnterBody}
        />
      </div>
      {blocks.map((block, i) => (
        <div
          key={blockIds[i] ?? i}
          data-index={i}
          onMouseDown={(e) => handleRowMouseDown(e, i)}
          onMouseMove={(e) => handleRowMouseMove(e, i)}
          class={`block-row ${selectedBlocks.has(i) ? "block-row--selected" : ""} ${
            activeBlockIndex === i ? "block-row--active" : ""
          } ${dropIndicator?.index === i ? `block-row--drop-${dropIndicator.position}` : ""}`}
          onClickCapture={(e) => handleRowClickCapture(e, i)}
          onDragOver={(e) => handleRowDragOver(e, i)}
          onDragLeave={(e) => handleRowDragLeave(e, i)}
          onDrop={(e) => handleRowDrop(e, i)}
        >
          {props.blockMarks?.[i] && (
            <span class={`block-date block-date--${props.blockMarks[i].tone}`}>{props.blockMarks[i].label}</span>
          )}
          <button
            type="button"
            class="block-drag-handle"
            draggable
            onDragStart={(e) => handleDragStart(e, i)}
            onDragEnd={() => {
              endDrag();
              setDropIndicator(null);
            }}
            title={t("blockEditor.dragToReorder")}
            aria-label={t("blockEditor.dragToReorder")}
          >
            <Icon name="drag-handle" size={16} />
          </button>
          <InsertMenu className="block-gutter-insert" title={t("blockEditor.insertBelow")} onInsert={(scaffold, focus) => onInsertAfter(i, scaffold, focus)} />
          <Block
            wikiTitles={props.wikiTitles}
            onOpenWikiLink={props.onOpenWikiLink}
            index={i}
            text={block}
            active={activeBlockIndex === i}
            onActivate={() => onActivate(i)}
            onChange={(v) => onChange(i, v)}
            onDeactivate={onDeactivate}
            onSplit={(cursor, paste) => onSplit(i, cursor, paste)}
            onMergeIntoPrevious={() => onMergeIntoPrevious(i)}
            onMergeNext={() => props.onMergeNext(i)}
            onIndentIntoPrevious={(caret) => props.onIndentIntoPrevious(i, caret)}
            onPasteImage={(file) => void handleImagePaste(i, file)}
            onEscalateSelectAll={onEscalateSelectAll}
            onExtendBlockSelection={(dir) => onExtendBlockSelection(i, dir)}
            onNavigateBlock={(dir, column, x) => onNavigateBlock(i, dir, column, x)}
            peerEditors={collabPeers.filter((p) => p.activeBlock === i)}
            bibliography={bibliography}
          />
        </div>
      ))}
      {!lastBlockEmpty && !editing && (
        <div class="block-add-row">
          <div class="block-add" onClick={onAddBlock} role="button" aria-label={t("blockEditor.addNewBlock")}>
            {"\u00a0"}
          </div>
          <InsertMenu className="block-gutter-insert block-gutter-insert--end" title={t("insertMenu.addBlock")} onInsert={(scaffold, focus) => onInsertAfter(blocks.length - 1, scaffold, focus)} />
        </div>
      )}
    </div>
  );
}
