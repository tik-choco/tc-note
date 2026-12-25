import type { JSX, Ref } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import type { NoteSelection } from "../hooks/useNoteSelection";
import {
  buildFileTree, canDropInFolder, flattenFileTree, MAX_INDENT,
  type DocRef, type FileTreeNode, type FolderNode, type NoteNode,
} from "../lib/fileTree";
import { downloadFiles } from "../lib/downloadFiles";
import { sharedPageOf, usePageShares } from "../lib/folderTree";
import { createLocalStore } from "../lib/localStore";
import { createFolder, renameFolder, type Folder, type NoteMeta } from "../lib/mistlib";
import { fileKind, FILE_ACCEPT, type NoteFile } from "../lib/noteFiles";
import { isImeComposing } from "../lib/util";
import { DeleteDialog } from "./fileTree/DeleteDialog";
import { FileTreeIcon } from "./fileTree/FileTreeIcon";
import { FileTreeMenu, type FileTreeMenuItem } from "./fileTree/FileTreeMenu";
import { useMarquee } from "./fileTree/useMarquee";
import "../styles/file-tree.css";

export type { DocRef } from "../lib/fileTree";

export interface FileTreeProps {
  notes: NoteMeta[];
  folders: Folder[];
  files: NoteFile[];
  icons: Record<string, string>;
  activeRef: DocRef | null;
  scores: Record<DocRef, { total: number; at: number }>;
  selection: NoteSelection;
  query: string;
  onQueryChange(q: string): void;
  searchInputRef: Ref<HTMLInputElement>;
  onFullSearch(): void;
  onOpen(ref: DocRef, options: { newTab: boolean }): void;
  onNewNote(folderId: string | null): void;
  onImport(files: File[], folderId: string | null): void;
  onShare(target: { kind: "note" | "folder"; id: string }, anchor: DOMRect): void;
  onMoveDocs(refs: DocRef[], folderId: string | null): void;
  onDeleteDocs(refs: DocRef[]): void;
  onDeleteFolder(id: string): void;
  onMoveFolder(id: string, parentId: string | null): void;
  onFoldersChanged(): void;
  onDownloadFailed(): void;
}

const expandedStore = createLocalStore("tc-note:file-tree-expanded", raw =>
  Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [],
);

const NOTE_ID = "text/tc-note-id";
const NOTE_IDS = "text/tc-note-ids";
const DOC_REF = "text/tc-doc-ref";
const FOLDER_ID = "text/tc-folder-id";

type DragItem = { kind: "docs"; refs: DocRef[] } | { kind: "folder"; id: string };
type FolderEdit = { kind: "create"; parentId: string | null } | { kind: "rename"; node: FolderNode };
type Menu = {
  node: FileTreeNode | null;
  origin: HTMLElement;
  x: number;
  y: number;
  move: boolean;
};

function readDrag(data: DataTransfer): DragItem | null {
  const folder = data.getData(FOLDER_ID);
  if (folder) return { kind: "folder", id: folder };
  const multiple = data.getData(NOTE_IDS);
  if (multiple) {
    try {
      const ids: unknown = JSON.parse(multiple);
      if (Array.isArray(ids)) {
        const valid = ids.filter((id): id is string => typeof id === "string" && id.length > 0);
        if (valid.length) return { kind: "docs", refs: [...new Set(valid)] };
      }
    } catch {
      // Older sidebar drags can still supply the single id.
    }
  }
  const ref = data.getData(NOTE_ID) || data.getData(DOC_REF);
  return ref ? { kind: "docs", refs: [ref] } : null;
}

export function FileTree(props: FileTreeProps) {
  const { notes, folders, files, selection, query, activeRef, onQueryChange, onOpen } = props;
  const t = useT();
  const pageShares = usePageShares();
  const tree = useMemo(() => {
    const sharedPages = new Map<string, string>();
    for (const id of Object.keys(pageShares)) {
      const folder = folders.find(item => item.id === id);
      const noteId = folder && sharedPageOf(folder, notes, folders);
      if (noteId) sharedPages.set(id, noteId);
    }
    return buildFileTree(notes, folders, files, sharedPages);
  }, [notes, folders, files, pageShares]);
  const storedExpanded = expandedStore.use();
  const [temporaryExpanded, setTemporaryExpanded] = useState<string[] | null>(null);
  const expanded = useMemo(() => new Set(temporaryExpanded ?? storedExpanded), [temporaryExpanded, storedExpanded]);
  const [focusedFolderId, setFocusedFolderId] = useState<string | null>(null);
  const scope = focusedFolderId === null ? undefined : tree.folders.get(focusedFolderId);
  const scopeId = scope?.folder.id ?? null;
  const searching = query.trim() !== "";
  const rows = useMemo(() => flattenFileTree(tree, scopeId, expanded, query), [tree, scopeId, expanded, query]);
  const orderedRefs = useMemo(() => rows.flatMap(({ node }) => node.kind === "folder" ? [] : [node.ref]), [rows]);
  const docs = useMemo(() => new Map([...tree.children.values()].flat().flatMap(node =>
    node.kind === "folder" ? [] : [[node.ref, node] as const])), [tree]);
  const listId = searching ? "file-tree:search" : `file-tree:folder:${scopeId ?? ""}`;

  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [edit, setEdit] = useState<FolderEdit | null>(null);
  const [editName, setEditName] = useState("");
  const [menu, setMenu] = useState<Menu | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  const [deletion, setDeletion] = useState<{ message: string; run(): void } | null>(null);
  const [compact, setCompact] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const requestFocus = useRef<{ key: string | null } | null>(null);
  const editInput = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const importTarget = useRef<string | null>(null);
  const drag = useRef<DragItem | null>(null);
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const longPressed = useRef(false);
  const beforeMarquee = useRef<{ refs: DocRef[]; additive: boolean }>({ refs: [], additive: false });
  const inMarquee = useRef<DocRef[]>([]);
  const marquee = useMarquee(rootRef, {
    onStart(additive) {
      beforeMarquee.current = { refs: [...selection.selectedIds], additive };
      inMarquee.current = [];
      selection.select(listId, additive ? beforeMarquee.current.refs : []);
    },
    onSpan(top, bottom) {
      const refs = rows.flatMap(({ node }) => {
        const rect = node.kind === "folder" ? undefined : rowRefs.current.get(node.key)?.getBoundingClientRect();
        return node.kind !== "folder" && rect && rect.top <= bottom && rect.bottom >= top ? [node.ref] : [];
      });
      if (refs.length === inMarquee.current.length && refs.every((ref, i) => ref === inMarquee.current[i])) return;
      inMarquee.current = refs;
      const { refs: before, additive } = beforeMarquee.current;
      selection.select(listId, additive ? [...refs, ...before] : refs);
    },
    onEnd(cancelled) {
      if (cancelled) selection.select(listId, beforeMarquee.current.refs);
      // Delete and the arrow keys then act on what was just selected.
      const first = cancelled ? undefined : docs.get(inMarquee.current[0]);
      const row = first && rowRefs.current.get(first.key);
      (row ?? treeRef.current)?.focus({ preventScroll: true });
    },
  });
  const tabbableKey = rows.find(({ node }) => node.key === focusedKey)?.node.key ??
    rows.find(({ node }) => node.kind !== "folder" && node.ref === activeRef)?.node.key ??
    rows[0]?.node.key;

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width < 224));
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  useEffect(() => () => {
    if (press.current) window.clearTimeout(press.current.timer);
  }, []);

  useEffect(() => {
    if (!menu || !longPressed.current) return;
    // A touch that opened the menu can still synthesize a click.
    const resetPress = () => { longPressed.current = false; };
    const suppressClick = (event: MouseEvent) => {
      if (!longPressed.current) return;
      resetPress();
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("pointerdown", resetPress, true);
    document.addEventListener("click", suppressClick, true);
    return () => {
      document.removeEventListener("pointerdown", resetPress, true);
      document.removeEventListener("click", suppressClick, true);
    };
  }, [menu]);

  useLayoutEffect(() => {
    if (edit) {
      editInput.current?.focus();
      editInput.current?.select();
    }
  }, [edit]);

  useLayoutEffect(() => {
    if (edit || !requestFocus.current) return;
    const key = requestFocus.current.key ?? tabbableKey;
    const row = (key ? rowRefs.current.get(key) : undefined) ??
      (tabbableKey ? rowRefs.current.get(tabbableKey) : undefined);
    (row ?? treeRef.current)?.focus({ preventScroll: true });
    requestFocus.current = null;
  });

  function setExpanded(id: string, open: boolean) {
    if (expanded.has(id) === open) return;
    const next = open ? [...expanded, id] : [...expanded].filter(value => value !== id);
    try {
      expandedStore.set(next);
      setTemporaryExpanded(null);
    } catch {
      setTemporaryExpanded(next);
    }
  }

  function showFolder(id: string | null, returnTo: string | null = null) {
    setFocusedFolderId(id);
    setFocusedKey(returnTo);
    setEdit(null);
    setMenu(null);
    if (searching) onQueryChange("");
    requestFocus.current = { key: returnTo };
    if (rootRef.current) rootRef.current.scrollTop = 0;
  }

  function openRow(node: FileTreeNode, modifiers: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
    if (node.kind === "folder") {
      if (searching) showFolder(node.folder.id);
      else setExpanded(node.folder.id, !expanded.has(node.folder.id));
    } else if (modifiers.ctrlKey || modifiers.metaKey) {
      onOpen(node.ref, { newTab: true });
    } else if (selection.onRowClick(listId, orderedRefs, node.ref, modifiers)) {
      onOpen(node.ref, { newTab: false });
    }
  }

  function share(node: FolderNode | NoteNode, anchor: DOMRect) {
    const target = node.kind === "folder"
      ? { kind: "folder" as const, id: node.folder.id }
      : { kind: "note" as const, id: node.note.id };
    props.onShare(target, anchor);
  }

  function createFolderRow(parentId: string | null) {
    if (searching) {
      if (parentId !== null) setFocusedFolderId(parentId);
      onQueryChange("");
    }
    if (parentId !== null) setExpanded(parentId, true);
    setEditName("");
    setEdit({ kind: "create", parentId });
  }

  function editKeys(event: JSX.TargetedKeyboardEvent<HTMLInputElement>, current: FolderEdit) {
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.stopPropagation();
    if (isImeComposing(event)) return;
    event.preventDefault();
    const name = event.currentTarget.value.trim();
    if (event.key === "Enter" && !name) return;
    let key = current.kind === "rename" ? current.node.key : null;
    if (event.key === "Enter") {
      if (current.kind === "rename") renameFolder(current.node.folder.id, name);
      else key = `folder:${createFolder(name, current.parentId).id}`;
      props.onFoldersChanged();
    }
    requestFocus.current = { key };
    setEdit(null);
  }

  function renderEdit(current: FolderEdit, level: number) {
    return (
      <div key={current.kind === "rename" ? current.node.key : "create"} role="treeitem" aria-level={level}
        aria-label={t("files.folderName")} class="file-tree-row file-tree-edit"
        style={{ "--file-tree-indent": `${Math.min(level - 1, MAX_INDENT) * 10}px` }}>
        <FileTreeIcon name="folder" />
        <input ref={editInput} value={editName} placeholder={t("files.folderName")}
          aria-label={t("files.folderName")} onInput={event => setEditName(event.currentTarget.value)}
          onKeyDown={event => editKeys(event, current)} onBlur={() => setEdit(null)} />
      </div>
    );
  }

  function onImportChange(event: JSX.TargetedEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const imported = Array.from(input.files ?? []);
    input.value = "";
    if (imported.length > 0) props.onImport(imported, importTarget.current);
  }

  function draggedFolders(item: DragItem): string[] {
    if (item.kind === "folder") return [item.id];
    return item.refs.flatMap(ref => {
      const wrapper = tree.notes.get(ref)?.sharedFolderId;
      return wrapper ? [wrapper] : [];
    });
  }

  function move(item: DragItem, parentId: string | null) {
    const folderIds = draggedFolders(item);
    if (!canDropInFolder(tree, parentId, folderIds)) return;
    for (const id of folderIds) {
      if (tree.rawParents.has(id) && tree.rawParents.get(id) !== parentId) props.onMoveFolder(id, parentId);
    }
    if (item.kind === "docs") {
      const moved = item.refs.filter(ref => {
        const node = docs.get(ref);
        if (node?.kind === "file") return node.file.folderId !== parentId;
        return node && node.sharedFolderId === null && node.note.folderId !== parentId;
      });
      if (moved.length) props.onMoveDocs(moved, parentId);
    }
  }

  function dragStart(event: JSX.TargetedDragEvent<HTMLDivElement>, node: FileTreeNode) {
    const data = event.dataTransfer;
    if (!data) return;
    cancelPress();
    // Several selected rows are always dragged to move them.
    const moving = node.kind !== "folder" && selection.dragIds(node.ref).length > 1;
    if (!moving && marquee.takeDrag(event)) return;
    data.effectAllowed = "move";
    if (node.kind === "folder") {
      drag.current = { kind: "folder", id: node.folder.id };
      data.setData(FOLDER_ID, node.folder.id);
    } else {
      data.setData(DOC_REF, node.ref);
      const refs = selection.dragIds(node.ref);
      drag.current = { kind: "docs", refs };
      if (node.kind === "note") data.setData(NOTE_ID, node.note.id);
      if (refs.length > 1) data.setData(NOTE_IDS, JSON.stringify(refs));
    }
  }

  function dropHandlers(parentId: string | null, key: string) {
    return {
      onDragOver(event: JSX.TargetedDragEvent<HTMLElement>) {
        event.stopPropagation();
        const data = event.dataTransfer;
        if (!data) return;
        const external = data.types.includes("Files");
        const internal = data.types.some(type => type === NOTE_ID || type === NOTE_IDS || type === DOC_REF || type === FOLDER_ID);
        if (!external && !internal) return;
        const allowed = canDropInFolder(tree, parentId, drag.current ? draggedFolders(drag.current) : []);
        event.preventDefault();
        data.dropEffect = allowed ? (external ? "copy" : "move") : "none";
        setDropKey(allowed ? key : null);
      },
      onDragLeave(event: JSX.TargetedDragEvent<HTMLElement>) {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDropKey(current => current === key ? null : current);
      },
      onDrop(event: JSX.TargetedDragEvent<HTMLElement>) {
        event.preventDefault();
        event.stopPropagation();
        setDropKey(null);
        const data = event.dataTransfer;
        if (!data) return;
        const item = readDrag(data) ?? drag.current;
        drag.current = null;
        if (data.files.length > 0) {
          if (canDropInFolder(tree, parentId)) props.onImport(Array.from(data.files), parentId);
        } else if (item) move(item, parentId);
      },
    };
  }

  function openMenu(origin: HTMLElement, node: FileTreeNode | null, x: number, y: number) {
    setMenu({ origin, node, x, y, move: false });
  }

  function contextMenu(event: JSX.TargetedMouseEvent<HTMLElement>, node: FileTreeNode | null) {
    if (event.target instanceof HTMLInputElement) return;
    event.preventDefault();
    event.stopPropagation();
    const touch = press.current !== null;
    cancelPress();
    if (longPressed.current) return;
    longPressed.current = touch;
    openMenu(event.currentTarget, node, event.clientX, event.clientY);
  }

  function keyMenu(event: JSX.TargetedKeyboardEvent<HTMLElement>, node: FileTreeNode | null) {
    if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return false;
    event.preventDefault();
    event.stopPropagation();
    const origin = event.currentTarget;
    const rect = origin.getBoundingClientRect();
    openMenu(origin, node, rect.left + 8, Math.min(rect.bottom, rect.top + 30));
    return true;
  }

  function cancelPress() {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  }

  function startPress(event: JSX.TargetedPointerEvent<HTMLElement>, node: FileTreeNode | null) {
    cancelPress();
    longPressed.current = false;
    if (event.pointerType !== "touch" || !event.isPrimary || event.target instanceof HTMLInputElement) return;
    const x = event.clientX;
    const y = event.clientY;
    const origin = event.currentTarget;
    press.current = {
      x, y,
      timer: window.setTimeout(() => {
        press.current = null;
        longPressed.current = true;
        openMenu(origin, node, x, y + 8);
      }, 500),
    };
  }

  function trackPress(event: JSX.TargetedPointerEvent<HTMLElement>) {
    const start = press.current;
    if (start && Math.hypot(start.x - event.clientX, start.y - event.clientY) > 8) cancelPress();
  }

  function cancelMenu() {
    menu?.origin.focus({ preventScroll: true });
    setMenu(null);
  }

  function download(nodes: readonly FileTreeNode[], name: string, forceZip: boolean) {
    void downloadFiles(nodes, folder => tree.children.get(folder.folder.id) ?? [], {
      archiveName: name,
      forceZip,
      untitled: t("files.untitled"),
    }).catch(() => props.onDownloadFailed());
  }

  function menuItems(current: Menu): FileTreeMenuItem[] {
    const node = current.node;
    const parentId = node?.kind === "folder" ? node.folder.id : scopeId;
    const item = (label: FileTreeMenuItem["label"], icon: FileTreeMenuItem["icon"], run: () => void,
      danger = false): FileTreeMenuItem => ({
      label, icon, danger,
      run: () => {
        cancelMenu();
        run();
      },
    });
    const addItems = [
      item(t("files.newNote"), "note", () => props.onNewNote(parentId)),
      item(t("files.newFolder"), "folder", () => createFolderRow(parentId)),
      item(t("files.import"), "upload", () => {
        importTarget.current = parentId;
        importInput.current?.click();
      }),
    ];
    if (!node) return [
      ...addItems,
      item(t("files.download"), "download", () => download(tree.children.get(scopeId) ?? [], scope?.name ?? t("files.tree"), true)),
    ];
    if (node.kind === "folder") return [
      item(t("files.enter"), "arrow-forward", () => showFolder(node.folder.id)),
      item(t("files.share"), "share", () => share(node, current.origin.getBoundingClientRect())),
      ...addItems,
      item(t("files.download"), "download", () => download([node], node.name, true)),
      item(t("files.rename"), "edit", () => {
        setEditName(node.name);
        setEdit({ kind: "rename", node });
      }),
      item(t("files.delete"), "delete", () => props.onDeleteFolder(node.folder.id), true),
    ];

    const refs = selection.dragIds(node.ref);
    if (current.move) {
      const moving: DragItem = { kind: "docs", refs };
      const folderIds = draggedFolders(moving);
      return [
        item(t("files.home"), "home", () => move(moving, null)),
        ...flattenFileTree(tree, null, new Set(tree.folders.keys()), "").flatMap(({ node, level }) =>
          node.kind === "folder" && canDropInFolder(tree, node.folder.id, folderIds)
            ? [{ ...item(node.name, "folder", () => move(moving, node.folder.id)), level: Math.min(level, MAX_INDENT) }]
            : []),
      ];
    }

    return [
      item(t("files.newTab"), "tab", () => onOpen(node.ref, { newTab: true })),
      ...(node.kind === "note"
        ? [item(t("files.share"), "share", () => share(node, current.origin.getBoundingClientRect()))]
        : []),
      ...(refs.length > 1 ? [{
        label: t("files.move"), icon: "folder" as const, submenu: true,
        run: () => setMenu({ ...current, move: true }),
      }] : []),
      item(t("files.download"), "download", () => {
        const selected = refs.flatMap(ref => docs.get(ref) ?? []);
        download(selected, t("files.tree"), refs.length > 1);
      }),
      item(t("files.delete"), "delete", () => props.onDeleteDocs(refs), true),
    ];
  }

  function focusRow(index: number) {
    const row = rows[index];
    if (row) rowRefs.current.get(row.node.key)?.focus();
  }

  /** Delete (the Mac delete key reports Backspace) asks before removing the
   * selection, or the focused row when it is not part of one. */
  function deleteKey(event: JSX.TargetedKeyboardEvent<HTMLElement>, node: FileTreeNode | null) {
    if (event.key !== "Delete" && event.key !== "Backspace") return false;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
    event.preventDefault();
    event.stopPropagation();
    if (node?.kind === "folder") {
      setDeletion({
        message: t("files.confirmDeleteFolder", { name: node.name || t("files.untitled") }),
        run: () => props.onDeleteFolder(node.folder.id),
      });
      return true;
    }
    const refs = node ? selection.dragIds(node.ref) : [...selection.selectedIds];
    if (refs.length === 0) return true;
    setDeletion({
      message: refs.length > 1
        ? t("files.confirmDeleteMany", { count: refs.length })
        : t("files.confirmDelete", { name: docs.get(refs[0])?.name || t("files.untitled") }),
      run: () => props.onDeleteDocs(refs),
    });
    return true;
  }

  function rowKeys(event: JSX.TargetedKeyboardEvent<HTMLDivElement>, index: number) {
    if (isImeComposing(event)) return;
    const { node } = rows[index];
    if (keyMenu(event, node) || event.target !== event.currentTarget || deleteKey(event, node)) return;
    const folderId = node.kind === "folder" ? node.folder.id : null;
    switch (event.key) {
      case "ArrowDown": focusRow(index + 1); break;
      case "ArrowUp": focusRow(index - 1); break;
      case "Home": focusRow(0); break;
      case "End": focusRow(rows.length - 1); break;
      case "ArrowRight":
        if (folderId === null || searching) return;
        if (!expanded.has(folderId)) setExpanded(folderId, true);
        else if (rows[index + 1]?.node.parentId === folderId) focusRow(index + 1);
        break;
      case "ArrowLeft":
        if (searching) return;
        if (folderId !== null && expanded.has(folderId)) setExpanded(folderId, false);
        else if (node.parentId !== scopeId) focusRow(rows.findIndex(row =>
          row.node.kind === "folder" && row.node.folder.id === node.parentId));
        break;
      case "Enter":
      case " ": openRow(node, event); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function renderRow(index: number) {
    const { node, level, position, siblingCount } = rows[index];
    if (edit?.kind === "rename" && edit.node.key === node.key) return renderEdit(edit, level);
    const folder = node.kind === "folder" ? node : null;
    const note = node.kind === "note" ? node : null;
    const doc = node.kind !== "folder" ? node : null;
    const shared = folder?.folder.shared || (note && note.sharedFolderId !== null);
    const icon = note && Object.hasOwn(props.icons, note.note.id) ? props.icons[note.note.id] : null;
    const kind = node.kind === "file" ? fileKind(node.file) : null;
    const name = node.name || t("files.untitled");
    const active = doc !== null && doc.ref === activeRef;
    // A single click also selects; that is already shown as the open document.
    const selected = doc ? (selection.count > 1 || !active) && selection.selectedIds.has(doc.ref) : undefined;
    const score = doc && Object.hasOwn(props.scores, doc.ref) ? props.scores[doc.ref] : null;
    const date = score ? new Date(score.at) : null;
    const targetId = folder ? folder.folder.id : node.parentId;
    const indent = Math.min(level - 1, MAX_INDENT);

    return (
      <div key={node.key} role="treeitem" class="file-tree-row" ref={element => {
        if (element) rowRefs.current.set(node.key, element);
        else rowRefs.current.delete(node.key);
      }}
        aria-label={shared ? `${name} (${t("files.shared")})` : name}
        aria-level={level} aria-posinset={position} aria-setsize={siblingCount}
        aria-expanded={folder && !searching ? expanded.has(folder.folder.id) : undefined}
        aria-selected={selected} aria-current={active || undefined} aria-haspopup="menu"
        tabIndex={tabbableKey === node.key ? 0 : -1}
        data-drop={dropKey === node.key || undefined}
        style={{ "--file-tree-indent": `${indent * 10}px` }}
        draggable
        onFocus={() => setFocusedKey(node.key)}
        onClick={event => {
          if (longPressed.current) {
            longPressed.current = false;
            return;
          }
          event.currentTarget.focus({ preventScroll: true });
          openRow(node, event);
        }}
        onMouseDown={event => {
          if (event.button === 1 || event.shiftKey) event.preventDefault();
        }}
        onAuxClick={event => {
          if (doc && event.button === 1) {
            event.preventDefault();
            onOpen(doc.ref, { newTab: true });
          }
        }}
        onDblClick={event => {
          if (folder && !(event.target instanceof Element && event.target.closest("button"))) showFolder(folder.folder.id);
        }}
        onKeyDown={event => rowKeys(event, index)}
        onContextMenu={event => contextMenu(event, node)}
        onPointerDown={event => {
          event.stopPropagation();
          startPress(event, node);
          marquee.press(event, true);
        }}
        onDragStart={event => dragStart(event, node)}
        onDragEnd={() => {
          drag.current = null;
          setDropKey(null);
        }}
        {...dropHandlers(targetId, node.key)}
      >
        {indent > 0 && (
          <span class="file-tree-guides" aria-hidden="true">
            {Array.from({ length: indent }, (_, i) => <span key={i} />)}
          </span>
        )}
        <span class="file-tree-caret" aria-hidden="true">
          {folder && !searching && <FileTreeIcon name={expanded.has(folder.folder.id) ? "chevron-down" : "chevron-right"} />}
        </span>
        <span class="file-tree-type" aria-hidden="true">
          {icon || <FileTreeIcon name={kind === "other" ? "file" : kind ?? (folder ? "folder" : "note")} />}
        </span>
        <span class="file-tree-name" title={name}>{name}</span>
        {shared && <span class="file-tree-shared" title={t("files.shared")}><FileTreeIcon name="share" /></span>}
        {score && (
          <span class="file-tree-score">
            {score.total}
            {!compact && date && Number.isFinite(date.getTime()) && (
              <span class="file-tree-score-date"> · {date.getMonth() + 1}/{date.getDate()}</span>
            )}
          </span>
        )}
        {(folder || note) && (
          <span class="file-tree-actions">
            {folder && <button type="button" aria-label={t("files.enter")} title={t("files.enter")}
              tabIndex={tabbableKey === node.key ? 0 : -1} onClick={event => {
                event.stopPropagation();
                showFolder(folder.folder.id);
              }}><FileTreeIcon name="arrow-forward" /></button>}
            <button type="button" aria-label={t("files.share")} title={t("files.share")}
              tabIndex={tabbableKey === node.key ? 0 : -1} onClick={event => {
                event.stopPropagation();
                if (node.kind !== "file") share(node, event.currentTarget.getBoundingClientRect());
              }}><FileTreeIcon name="share" /></button>
          </span>
        )}
      </div>
    );
  }

  const createParent = edit?.kind === "create" ? edit.parentId : undefined;

  return (
    <div class="file-tree" ref={rootRef} onScroll={cancelPress}
      onPointerDown={event => marquee.press(event, false)}
      onContextMenu={event => {
        if (event.target === event.currentTarget) {
          event.preventDefault();
          const origin = treeRef.current;
          if (origin) openMenu(origin, null, event.clientX, event.clientY);
        }
      }}>
      <div class="file-tree-toolbar">
        <label class="file-tree-search">
          <FileTreeIcon name="search" />
          <input ref={props.searchInputRef} type="search" aria-label={t("files.search")}
            placeholder={t("files.search")} value={query} onInput={event => onQueryChange(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key === "Escape" && !isImeComposing(event)) {
                event.preventDefault();
                onQueryChange("");
              }
            }} />
        </label>
        <button type="button" title={t("files.fullSearch")} aria-label={t("files.fullSearch")}
          onClick={props.onFullSearch}><FileTreeIcon name="full-search" /></button>
      </div>

      {scope && (
        <div class="file-tree-location">
          <button type="button" aria-label={t("files.home")} title={t("files.home")} data-drop={dropKey === "home" || undefined}
            {...dropHandlers(null, "home")} onClick={() => showFolder(null)}><FileTreeIcon name="home" /></button>
          <button type="button" aria-label={t("files.back")} title={t("files.back")} data-drop={dropKey === "back" || undefined}
            {...dropHandlers(scope.parentId, "back")}
            onClick={() => showFolder(scope.parentId, scope.key)}><FileTreeIcon name="back" /></button>
          <span class="file-tree-name" title={scope.name}>{scope.name}</span>
        </div>
      )}

      <div class="file-tree-list" ref={treeRef} role="tree" aria-multiselectable="true" aria-label={t("files.tree")}
        tabIndex={rows.length === 0 ? 0 : -1} data-drop={dropKey === "blank" || undefined}
        data-selecting={marquee.box !== null || selection.count > 1 || undefined}
        onClick={event => {
          if (event.target === event.currentTarget) event.currentTarget.focus({ preventScroll: true });
        }}
        onKeyDown={event => {
          if (event.target === event.currentTarget && !isImeComposing(event) && !keyMenu(event, null)) deleteKey(event, null);
        }}
        onContextMenu={event => contextMenu(event, null)}
        onPointerDown={event => startPress(event, null)}
        onPointerMove={trackPress} onPointerUp={cancelPress} onPointerCancel={cancelPress}
        {...dropHandlers(scopeId, "blank")}
      >
        {edit?.kind === "create" && createParent === scopeId && renderEdit(edit, 1)}
        {rows.map(({ node, level }, index) => (
          edit?.kind === "create" && node.kind === "folder" && node.folder.id === createParent
            ? [renderRow(index), renderEdit(edit, level + 1)]
            : renderRow(index)
        ))}
      </div>

      {marquee.box && (
        <div class="file-tree-marquee" aria-hidden="true" style={{
          left: `${marquee.box.left}px`, top: `${marquee.box.top}px`,
          width: `${marquee.box.width}px`, height: `${marquee.box.height}px`,
        }} />
      )}

      <input ref={importInput} type="file" multiple accept={`.md,.bib,${FILE_ACCEPT}`} hidden onChange={onImportChange} />
      {menu && (
        <FileTreeMenu anchor={menu} items={menuItems(menu)}
          label={t(menu.move ? "files.move" : "files.actions")}
          onDismiss={() => setMenu(null)} onCancel={cancelMenu} />
      )}
      {deletion && (
        <DeleteDialog message={deletion.message} onClose={() => setDeletion(null)} onConfirm={() => {
          setDeletion(null);
          requestFocus.current = { key: null };
          deletion.run();
        }} />
      )}
    </div>
  );
}
