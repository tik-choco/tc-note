import { formatShortcut } from "../lib/shortcuts";
import type { CollabStatus, CollabUser, PeerInfo } from "../lib/collab";
import type { RoomSource } from "../hooks/useCollab";
import { useAppSettings, useT } from "../hooks/useAppSettings";
import { CollabButton } from "./CollabButton";
import { Icon } from "./Icon";
import { saveStatus } from "./saveStatus";
import { ToolbarMenu } from "./ToolbarMenu";

export function EditorToolbar(props: {
  onQuickSwitch: () => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  status: string;
  onRetrySave: () => void;
  activeId: string;
  collabStatus: CollabStatus;
  collabRoomId: string | null;
  collabRoomSource: RoomSource;
  collabPeers: PeerInfo[];
  collabUser: CollabUser;
  onCollabShare: () => void;
  onCollabLeave: () => void;
  onCollabJoinById: (roomId: string) => Promise<string | null>;
  onCollabUpdateUser: (user: CollabUser) => void;
  onOpenSettings: () => void;
  onNewNote: () => void;
  onFullSearch: () => void;
  chatOpen: boolean;
  onToggleChat: () => void;
  reviewOpen: boolean;
  onToggleReview: () => void;
  historyOpen: boolean;
  onToggleHistory: () => void;
  onShareMeeting?: () => void;
}) {
  const {
    sidebarOpen,
    onToggleSidebar,
    status,
    activeId,
    collabStatus,
    collabRoomId,
    collabRoomSource,
    collabPeers,
    collabUser,
    onCollabShare,
    onCollabLeave,
    onCollabJoinById,
    onCollabUpdateUser,
    onOpenSettings,
    chatOpen,
    onToggleChat,
    reviewOpen,
    onToggleReview,
    historyOpen,
    onToggleHistory,
  } = props;
  const t = useT();
  const { resolvedTheme, setTheme } = useAppSettings();

  const sidebarLabel = t(sidebarOpen ? "editorToolbar.toggleSidebar.hide" : "editorToolbar.toggleSidebar.show");
  const isSaveError = status.startsWith("save-error:");

  return (
    <div class={isSaveError ? "toolbar toolbar--save-error" : "toolbar"}>
      <button
        type="button"
        class="icon-btn"
        onClick={onToggleSidebar}
        title={sidebarLabel}
        aria-label={sidebarLabel}
      >
        <Icon name="menu" />
      </button>
      <button
        type="button"
        class="icon-btn"
        onClick={props.onQuickSwitch}
        title={`${t("wiki.quickSwitcher")} (${formatShortcut("Mod+O")})`}
        aria-label={t("wiki.quickSwitcher")}
        aria-keyshortcuts="Control+O Meta+O"
      >
        <Icon name="search" />
      </button>
      <div class="spacer" />
      {props.onShareMeeting && (
        <button
          type="button"
          class="icon-btn icon-btn--accent"
          onClick={props.onShareMeeting}
          title={t("meetingShare.title")}
          aria-label={t("meetingShare.title")}
          aria-haspopup="dialog"
        >
          <Icon name="share" />
        </button>
      )}
      <CollabButton
        status={collabStatus}
        roomId={collabRoomId}
        roomSource={collabRoomSource}
        peers={collabPeers}
        user={collabUser}
        activeNoteId={activeId}
        onShare={onCollabShare}
        onLeave={onCollabLeave}
        onJoinById={onCollabJoinById}
        onUpdateUser={onCollabUpdateUser}
      />
      {saveStatus(t, status, props.onRetrySave)}
      <ToolbarMenu
        label={t("noteList.moreActions")}
        items={[
          { label: t("sidebar.newNote"), icon: "add", onSelect: props.onNewNote, shortcut: formatShortcut("Alt+N") },
          {
            label: t("shortcutsModal.globalSearch"),
            icon: "search",
            onSelect: props.onFullSearch,
            shortcut: formatShortcut("Mod+Shift+F"),
          },
          { label: t("editorToolbar.chatTitle"), icon: "chat", onSelect: onToggleChat, checked: chatOpen, separated: true },
          { label: t("editorToolbar.reviewTitle"), icon: "rubric", onSelect: onToggleReview, checked: reviewOpen },
          { label: t("history.open"), icon: "history", onSelect: onToggleHistory, checked: historyOpen },
          {
            label: t(resolvedTheme === "dark" ? "editorToolbar.themeToggle.toLight" : "editorToolbar.themeToggle.toDark"),
            icon: resolvedTheme === "dark" ? "sun" : "moon",
            onSelect: () => setTheme(resolvedTheme === "dark" ? "light" : "dark"),
            separated: true,
          },
          { label: t("settings.title"), icon: "settings", onSelect: onOpenSettings },
        ]}
      />
    </div>
  );
}
