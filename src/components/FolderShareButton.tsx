import { useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import type { Folder } from "../lib/mistlib";
import { isValidRoomId, type CollabStatus } from "../lib/collab";
import { useAppSettings, useT } from "../hooks/useAppSettings";
import { useFolderVault } from "../hooks/useFolderVault";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss";
import { roomRevoked } from "../lib/vault/indexMetadata";
import { inviteUrl } from "../lib/folderInvite";
import { FolderVaultPanel, StopSharingButton } from "./FolderActions";
import { Icon } from "./Icon";

export function FolderShareButton(props: {
  folder: Folder;
  onSetRoom: (folderId: string, roomId: string | null) => void;
  liveStatus: CollabStatus | null;
  peerCount: number;
}) {
  const { folder, onSetRoom, liveStatus } = props;
  const t = useT();
  const { language, resolvedTheme } = useAppSettings();
  const [open, setOpen] = useState(false);
  const { vault, waitingForRestore } = useFolderVault(folder.roomId, open);
  const link = folder.roomId && open ? inviteUrl(folder.roomId, null, vault?.getView().config) : "";
  const [joinInput, setJoinInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"room" | "link" | "provider" | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  usePopoverDismiss(popoverRef, open, () => setOpen(false));

  function toggleOpen(e: JSX.TargetedMouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    setError(null);
    // The popover renders position:fixed (the sidebar's overflow containers
    // would clip an absolute one), so anchor it to the trigger's viewport
    // rect, clamped to the left screen edge.
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const width = Math.min(320, window.innerWidth - 16);
      setPos({
        top: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 360)),
        left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
      });
    }
    setOpen((v) => !v);
  }

  function handleGenerate(e: JSX.TargetedMouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    onSetRoom(folder.id, folder.roomId ?? crypto.randomUUID());
  }

  function handleJoinExisting(e: JSX.TargetedEvent<HTMLFormElement>) {
    e.preventDefault();
    e.stopPropagation();
    const id = joinInput.trim();
    if (!isValidRoomId(id)) {
      setError(t("folderShare.invalidRoomId"));
      return;
    }
    if (roomRevoked(id)) {
      setError(t("folderShare.revokedRoom"));
      return;
    }
    onSetRoom(folder.id, id);
    setJoinInput("");
    setError(null);
  }

  async function handleCopy(e: JSX.TargetedMouseEvent<HTMLButtonElement>, value: string, kind: NonNullable<typeof copied>) {
    e.stopPropagation();
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      // clipboard API unavailable — the room id is still selectable in the input
    }
  }

  return (
    <div class="folder-share" ref={popoverRef} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        class={`icon-btn folder-share-trigger ${folder.shared ? "folder-share-trigger--active" : ""} ${
          liveStatus === "connected" ? "folder-share-trigger--live" : ""
        }`}
        onClick={toggleOpen}
        ref={triggerRef}
        title={folder.shared ? t("folderShare.titleActive") : t("folderShare.titleInactive")}
        aria-label={t("folderShare.ariaLabel")}
      >
        <Icon name={liveStatus === "connected" ? "people" : "share"} />
      </button>
      {open && pos && (
        <div class="folder-share-popover" style={{ top: pos.top, left: pos.left,
          maxHeight: window.innerHeight - pos.top - 8, colorScheme: resolvedTheme }}>
          {folder.shared ? (
            <>
              <div class={`collab-badge collab-badge--${liveStatus ?? "idle"}`}>
                <span class="collab-badge-dot" aria-hidden="true" />
                {t(`folderShare.status.${liveStatus ?? "idle"}`)}
                {props.peerCount > 0 && <span>{t("collabButton.peersConnected", { count: props.peerCount })}</span>}
              </div>
              <p class="collab-hint">{t("folderShare.explainShared")}</p>
              <div class="collab-invite-row">
                <input
                  class="collab-invite-input"
                  readOnly
                  value={folder.roomId ?? ""}
                  onClick={(e) => (e.target as HTMLInputElement).select()}
                />
                <button type="button" class="icon-btn" onClick={e => void handleCopy(e, folder.roomId ?? "", "room")} title={t("folderShare.copyRoomId")} aria-label={t("folderShare.copyRoomId")}>
                  <Icon name={copied === "room" ? "check" : "content-copy"} size={17} />
                </button>
              </div>
              <div class="collab-invite-row">
                <input class="collab-invite-input" readOnly value={link} aria-label={t("collabButton.copyLink")}
                  onClick={e => e.currentTarget.select()} />
                <button type="button" class="icon-btn" onClick={e => void handleCopy(e, link, "link")} title={t("collabButton.copyLink")} aria-label={t("collabButton.copyLink")}>
                  <Icon name={copied === "link" ? "check" : "content-copy"} size={17} />
                </button>
              </div>
              <StopSharingButton waitingForRestore={waitingForRestore} onStop={() => onSetRoom(folder.id, null)} />
            </>
          ) : (
            <>
              <p class="collab-hint">{t("folderShare.explainIdle")}</p>
              <button
                type="button"
                class="icon-btn icon-btn--accent folder-share-generate"
                onClick={handleGenerate}
                disabled={liveStatus === "connecting"}
              >
                {t("folderShare.generateNew")}
              </button>
              <form class="collab-join-row" onSubmit={handleJoinExisting}>
                <input
                  class="collab-invite-input"
                  placeholder={t("folderShare.joinPlaceholder")}
                  value={joinInput}
                  onInput={(e) => setJoinInput((e.target as HTMLInputElement).value)}
                />
                <button
                  type="submit"
                  class="icon-btn"
                  disabled={!joinInput.trim() || liveStatus === "connecting"}
                  title={t("folderShare.joinSubmit")}
                  aria-label={t("folderShare.joinSubmit")}
                >
                  {liveStatus === "connecting" ? <span class="spinner" /> : <Icon name="arrow-forward" size={17} />}
                </button>
              </form>
            </>
          )}
          <p class="collab-hint">{t("folderShare.shortIds")}</p>
          {error && <div class="collab-error">{error}</div>}
          {vault && <FolderVaultPanel key={folder.roomId} vault={vault} locale={language} waitingForRestore={waitingForRestore}
            copied={copied === "provider"} onCopyRoom={(e, room) => void handleCopy(e, room, "provider")} />}
        </div>
      )}
    </div>
  );
}
