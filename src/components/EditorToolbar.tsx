import type { JSX } from "preact";
import type { NoteMeta } from "../lib/mistlib";
import { formatShortcut } from "../lib/shortcuts";
import type { CollabStatus, CollabUser, PeerInfo } from "../lib/collab";
import type { RoomSource } from "../hooks/useCollab";
import { useAppSettings, useT } from "../hooks/useAppSettings";
import { CollabButton } from "./CollabButton";
import { Icon } from "./Icon";

export function EditorToolbar(props: {
  onQuickSwitch: () => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  activeMeta: NoteMeta | undefined;
  status: string;
  onRetrySave: () => void;
  onToggleFavorite: (id: string, e: JSX.TargetedMouseEvent<HTMLButtonElement>) => void;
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
    activeMeta,
    status,
    onToggleFavorite,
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

  const isSaving = status === "saving" || status === "loading";
  const isSaved = status === "saved";
  const isSaveError = status.startsWith("save-error:");
  const isError = isSaveError || status.startsWith("load-error:");

  const sidebarLabel = t(sidebarOpen ? "editorToolbar.toggleSidebar.hide" : "editorToolbar.toggleSidebar.show");

  let displayStatus = "";
  if (status === "saving") displayStatus = t("editorToolbar.status.saving");
  else if (status === "loading") displayStatus = t("editorToolbar.status.loading");
  else if (isSaveError) {
    displayStatus = t("editorToolbar.status.saveRetryMessage");
  } else if (status.startsWith("load-error:")) {
    displayStatus = t("editorToolbar.status.loadError", { detail: status.slice("load-error:".length) });
  }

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
      <button
        type="button"
        class={`icon-btn ${activeMeta?.favorite ? "icon-btn--active" : ""}`}
        onClick={(e) => onToggleFavorite(activeId, e)}
        aria-label={t("editorToolbar.favoriteToggle")}
        title={t("editorToolbar.favoriteToggle")}
      >
        <Icon name={activeMeta?.favorite ? "star" : "star-outline"} />
      </button>
      <div class={isSaveError ? "toolbar-save-error" : undefined}>
        {/* Single live region so screen readers announce save-state changes —
            a nested role="alert" would double-announce the error. */}
        <span role="status" aria-live="polite">
          {isSaving && <span class="status">{displayStatus}</span>}
          {isError && <span class="status status--error">{displayStatus}</span>}
          {isSaved && (
            <span class="status status--ok" title={t("editorToolbar.status.saved")} aria-label={t("editorToolbar.status.saved")}>
              <Icon name="check" size={15} />
            </span>
          )}
        </span>
        {isSaveError && (
          <button type="button" onClick={props.onRetrySave}>
            {t("editorToolbar.retrySave")}
          </button>
        )}
      </div>
      <div class="toolbar-divider" />
      <button
        type="button"
        class={`icon-btn ${chatOpen ? "icon-btn--active" : ""}`}
        onClick={onToggleChat}
        title={t("editorToolbar.chatTitle")}
        aria-label={t("editorToolbar.chatTitle")}
        aria-pressed={chatOpen}
      >
        <Icon name="chat" />
      </button>
      <button
        type="button"
        class={`icon-btn ${reviewOpen ? "icon-btn--active" : ""}`}
        onClick={onToggleReview}
        title={t("editorToolbar.reviewTitle")}
        aria-label={t("editorToolbar.reviewTitle")}
        aria-pressed={reviewOpen}
      >
        <Icon name="rubric" />
      </button>
      <button
        type="button"
        class={`icon-btn ${historyOpen ? "icon-btn--active" : ""}`}
        onClick={onToggleHistory}
        title={t("history.open")}
        aria-label={t("history.open")}
        aria-pressed={historyOpen}
      >
        <Icon name="history" />
      </button>
      <button
        type="button"
        class="icon-btn"
        onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
        title={resolvedTheme === "dark" ? t("editorToolbar.themeToggle.toLight") : t("editorToolbar.themeToggle.toDark")}
        aria-label={resolvedTheme === "dark" ? t("editorToolbar.themeToggle.toLight") : t("editorToolbar.themeToggle.toDark")}
      >
        <Icon name={resolvedTheme === "dark" ? "sun" : "moon"} />
      </button>
      <button
        type="button"
        class="icon-btn"
        onClick={onOpenSettings}
        title={t("settings.title")}
        aria-label={t("settings.title")}
      >
        <Icon name="settings" />
      </button>
    </div>
  );
}
