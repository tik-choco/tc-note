import { describe, expect, it, vi } from "vitest";
import type { ComponentChildren, VNode } from "preact";
import { NotesEmptyState, NEW_NOTE_SHORTCUT } from "../NotesEmptyState";
import { formatShortcut } from "../../lib/shortcuts";
import { translate, type TranslationKey } from "../../lib/i18n";
import { NoteWorkspace } from "../NoteWorkspace";
import { BacklinksPanel } from "../BacklinksPanel";
import { OutlinePanel } from "../OutlinePanel";
import { StatusBar } from "../StatusBar";
import type { Language } from "../../lib/appSettings";

vi.mock("../../lib/mistlib", () => ({}));
vi.mock("../../hooks/useAppSettings", () => ({
  useT: () => (key: TranslationKey, params?: Record<string, string | number>) => translate("en", key, params),
  useAppSettings: () => ({ language: "en" }),
}));

// No jsdom in this project's test setup, so the component is called as a
// plain function and its returned virtual tree is inspected directly.
type AnyVNode = VNode<{ class?: string; children?: ComponentChildren; onClick?: () => void }>;

function isVNode(node: unknown): node is AnyVNode {
  return typeof node === "object" && node !== null && "props" in node && "type" in node;
}

function walk(node: unknown, visit: (vnode: AnyVNode) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
  } else if (isVNode(node)) {
    visit(node);
    walk(node.props.children, visit);
  }
}

function textOf(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isVNode(node)) return textOf(node.props.children);
  return "";
}

function findButton(tree: unknown, className = "sidebar-empty-hint-create"): AnyVNode {
  let button: AnyVNode | undefined;
  walk(tree, (vnode) => {
    if (vnode.type === "button" && vnode.props.class === className) button = vnode;
  });
  if (!button) throw new Error("no button rendered");
  return button;
}

function render(lang: Language, notes: string[], onCreateNote: () => void) {
  const t = (key: TranslationKey, params?: Record<string, string | number>) => translate(lang, key, params);
  return NotesEmptyState({ noteCount: notes.length, t, onCreateNote, onImportMarkdown: vi.fn() });
}

describe("NotesEmptyState", () => {
  it("shows the guide when there are no notes, creates one on click, then disappears", () => {
    const notes: string[] = [];
    const createNote = () => void notes.push("first");

    const empty = render("en", notes, createNote);
    expect(empty).not.toBeNull();
    const text = textOf(empty);
    expect(text).toContain("TC Note is a place to write and organize your notes in Markdown.");
    expect(text).toContain(formatShortcut(NEW_NOTE_SHORTCUT));

    const button = findButton(empty);
    expect(textOf(button)).toBe("Create your first note");
    button.props.onClick?.();
    expect(notes).toEqual(["first"]);

    expect(render("en", notes, createNote)).toBeNull();
  });

  it("is localized in Japanese and Chinese", () => {
    expect(textOf(findButton(render("ja", [], () => {})))).toBe("最初のノートを作成");
    expect(textOf(findButton(render("zh", [], () => {})))).toBe("创建第一篇笔记");
    expect(textOf(render("ja", [], () => {}))).toContain(`${formatShortcut(NEW_NOTE_SHORTCUT)} でも新規ノートを作成できます`);
    expect(textOf(render("zh", [], () => {}))).toContain(`也可以按 ${formatShortcut(NEW_NOTE_SHORTCUT)} 新建笔记`);
  });
});

it("offers creation and import while hiding note details in an empty workspace", () => {
  const onImportMarkdown = vi.fn();
  const workspace = NoteWorkspace({
    children: null,
    notes: [],
    activeId: "",
    activeMeta: undefined,
    outline: [],
    markdownChars: 0,
    collabPeers: [],
    onOpenNote: vi.fn(),
    onJump: vi.fn(),
    onCanvasClick: vi.fn(),
    onOpenShortcuts: vi.fn(),
    onCreateFirstNote: vi.fn(),
    onImportMarkdown,
    t: (key, params) => translate("en", key, params),
  });

  const components: unknown[] = [];
  walk(workspace, (node) => {
    components.push(node.type);
    if (node.type === NotesEmptyState) {
      const empty = NotesEmptyState(node.props as unknown as Parameters<typeof NotesEmptyState>[0]);
      expect(textOf(findButton(empty))).toBe("Create your first note");
      const importButton = findButton(empty, "sidebar-empty-hint-import");
      expect(textOf(importButton)).toBe("Import Markdown");
      importButton.props.onClick?.();
      expect(onImportMarkdown).toHaveBeenCalledOnce();
    }
    if (node.type === StatusBar) {
      expect(textOf(StatusBar(node.props as unknown as Parameters<typeof StatusBar>[0]))).toBe("");
    }
  });
  expect(components.filter((component) => component === NotesEmptyState)).toHaveLength(1);
  expect(components).toContain(StatusBar);
  expect(components).not.toContain(BacklinksPanel);
  expect(components).not.toContain(OutlinePanel);
});
