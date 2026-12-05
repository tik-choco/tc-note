import type { VNode } from "preact";
import { useState } from "preact/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Language } from "../../lib/appSettings";
import { translate, type Params, type TranslationKey } from "../../lib/i18n";
import { AiQueueIndicator } from "../AiQueueIndicator";
import { CollabButton } from "../CollabButton";
import { EditorToolbar } from "../EditorToolbar";
import { FolderShareButton } from "../FolderShareButton";
import { StopSharingButton } from "../FolderActions";
import { ToolbarMenu } from "../ToolbarMenu";

let language: Language;

vi.mock("preact/hooks", async (importOriginal) => ({
  ...await importOriginal<typeof import("preact/hooks")>(),
  useState: vi.fn((initial: unknown) => [initial, vi.fn()]),
  useEffect: vi.fn(),
  useRef: (initial: unknown) => ({ current: initial }),
}));

vi.mock("../../hooks/useAppSettings", () => ({
  useT: () => (key: TranslationKey, params?: Params) => translate(language, key, params),
  useAppSettings: () => ({ resolvedTheme: "light", setTheme: vi.fn() }),
}));

vi.mock("../../hooks/useFolderVault", () => ({
  useFolderVault: () => ({ vault: undefined, waitingForRestore: false }),
}));

vi.mock("../../hooks/useAiTaskQueue", () => ({
  useAiTaskQueue: () => [
    { id: 1, kind: "review", title: "First note", status: "running", progress: {} },
    { id: 2, kind: "review", title: "Second note", status: "complete" },
  ],
}));

type Element = VNode<{
  children?: unknown;
  role?: string;
  "aria-hidden"?: boolean | string;
  "aria-label"?: string;
  title?: string;
  onClick?: () => void;
}>;

function isElement(node: unknown): node is Element {
  return typeof node === "object" && node !== null && "type" in node && "props" in node;
}

function childText(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(childText).join(" ");
  if (isElement(node) && node.props["aria-hidden"] !== true && node.props["aria-hidden"] !== "true") {
    return childText(node.props.children);
  }
  return "";
}

// Check the rendered Preact tree in the Node test environment. Icon-only
// controls must have explicit names, even if their tooltip could supply one.
function namedButtons(tree: unknown, count: number) {
  const buttons: { name: string; onClick?: () => void }[] = [];

  function visit(node: unknown) {
    if (Array.isArray(node)) {
      node.forEach(visit);
    } else if (isElement(node)) {
      if (node.type === CollabButton) {
        visit(CollabButton(node.props as unknown as Parameters<typeof CollabButton>[0]));
      } else if (node.type === StopSharingButton) {
        visit(StopSharingButton(node.props as unknown as Parameters<typeof StopSharingButton>[0]));
      } else if (node.type === ToolbarMenu) {
        visit(ToolbarMenu(node.props as unknown as Parameters<typeof ToolbarMenu>[0]));
      } else {
        if (node.type === "button" || node.props.role === "button") {
          const label = node.props["aria-label"];
          expect((label ?? childText(node.props.children)).trim()).not.toBe("");
          if (label) expect(node.props.title?.trim()).not.toBeFalsy();
          buttons.push({ name: label ?? childText(node.props.children), onClick: node.props.onClick });
        }
        visit(node.props.children);
      }
    }
  }

  visit(tree);
  expect(buttons).toHaveLength(count);
  return buttons;
}

function checkButtons(tree: unknown, count: number) {
  return namedButtons(tree, count).map(({ name }) => name);
}

const noop = () => {};
const user = { name: "Editor", color: "#123456" };
const join = async () => null;
const folder = { id: "folder", name: "Notes", parentId: null };

const toolbarProps = {
  sidebarOpen: false, onToggleSidebar: noop, onQuickSwitch: noop, activeMeta: undefined,
  onRetrySave: noop, onToggleFavorite: noop, activeId: "note", collabStatus: "idle",
  collabRoomId: null, collabRoomSource: null, collabPeers: [], collabUser: user,
  onCollabShare: noop, onCollabLeave: noop, onCollabJoinById: join, onCollabUpdateUser: noop,
  onOpenSettings: noop, chatOpen: false, onToggleChat: noop, reviewOpen: false,
  onToggleReview: noop, historyOpen: false, onToggleHistory: noop,
  onNewNote: noop, onFullSearch: noop,
} satisfies Omit<Parameters<typeof EditorToolbar>[0], "status">;

it("offers an accessible Retry action when saving fails", () => {
  language = "en";
  const onRetrySave = vi.fn();
  const tree = EditorToolbar({ ...toolbarProps, status: "save-error:disk full", onRetrySave });
  expect(childText(tree)).toContain("Your edits are still in the editor.");
  const retry = namedButtons(tree, 6).find(({ name }) => name === "Retry");
  expect(retry).toBeDefined();
  retry?.onClick?.();
  expect(onRetrySave).toHaveBeenCalledTimes(1);
});

it("does not offer a save retry for a load error", () => {
  language = "en";
  const tree = EditorToolbar({ ...toolbarProps, status: "load-error:unavailable" });
  expect(checkButtons(tree, 5)).not.toContain("Retry");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(["ja", "en", "zh"] as const)("button names in %s", (locale) => {
  const t = (key: TranslationKey) => translate(locale, key);

  it.each([true, false])("names every toolbar button with sidebar open = %s", (sidebarOpen) => {
    language = locale;
    const labels = checkButtons(EditorToolbar({ ...toolbarProps, sidebarOpen, status: "saved" }), 5);
    expect(labels).toContain(t("wiki.quickSwitcher"));
    expect(labels).toContain(t("noteList.moreActions"));
    expect(labels[0]).toBe(t(sidebarOpen ? "editorToolbar.toggleSidebar.hide" : "editorToolbar.toggleSidebar.show"));
  });

  it("names every item of the open toolbar menu and runs the chosen action", () => {
    language = locale;
    const onToggleHistory = vi.fn();
    const tree = EditorToolbar({ ...toolbarProps, onToggleHistory, status: "saved" });
    const menu = (tree.props.children as unknown[]).find(
      (child): child is Element => isElement(child) && child.type === ToolbarMenu,
    )!;
    vi.mocked(useState).mockReturnValueOnce([true, noop]);
    // Rendering the menu itself consumes the open state queued above.
    const items = namedButtons(ToolbarMenu(menu.props as unknown as Parameters<typeof ToolbarMenu>[0]), 8);
    expect(items.map(({ name }) => name.trim())).toEqual([
      "noteList.moreActions", "sidebar.newNote", "shortcutsModal.globalSearch", "editorToolbar.chatTitle",
      "editorToolbar.reviewTitle", "history.open", "editorToolbar.themeToggle.toDark", "settings.title",
    ].map((key) => t(key as TranslationKey)));
    items[5].onClick?.();
    expect(onToggleHistory).toHaveBeenCalledTimes(1);
  });

  it.each([null, "room"])("names every collaboration button with room %s", (roomId) => {
    language = locale;
    vi.stubGlobal("window", { location: { href: "https://example.test/" } });
    vi.mocked(useState).mockReturnValueOnce([true, noop]);
    const labels = checkButtons(CollabButton({
      status: roomId ? "connected" : "idle", roomId, roomSource: "folder",
      peers: [], user, activeNoteId: "note", onShare: noop, onLeave: noop,
      onJoinById: join, onUpdateUser: noop,
    }), 3);
    expect(labels).toContain(t(roomId ? "collabButton.copyLink" : "collabButton.joinSubmit"));
  });

  it.each([null, "room"])("names every folder sharing button with room %s", (roomId) => {
    language = locale;
    // Supply the open popover state and its measured position without a DOM.
    vi.stubGlobal("window", { location: { href: "https://example.test/" }, innerHeight: 800 });
    vi.mocked(useState)
      .mockReturnValueOnce([true, noop])
      .mockReturnValueOnce(["", noop])
      .mockReturnValueOnce([null, noop])
      .mockReturnValueOnce([null, noop])
      .mockReturnValueOnce([{ top: 0, left: 0 }, noop]);
    const labels = checkButtons(FolderShareButton({
      folder: { ...folder, roomId, shared: !!roomId }, onSetRoom: noop, liveStatus: null, peerCount: 0,
    }), roomId ? 4 : 3);
    expect(labels).toContain(t(roomId ? "folderShare.copyRoomId" : "folderShare.joinSubmit"));
    if (roomId) expect(labels).toContain(t("collabButton.copyLink"));
  });

  it("names task rows and both queue actions", () => {
    language = locale;
    const labels = checkButtons(AiQueueIndicator({ onOpenTask: noop }), 4);
    expect(labels).toContain(t("aiQueue.cancel"));
    expect(labels).toContain(t("aiQueue.dismiss"));
  });
});
