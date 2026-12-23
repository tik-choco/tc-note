import { createPortal } from "preact/compat";
import "@tik-choco/mistvault/ui.css";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useAppSettings, useT } from "../hooks/useAppSettings";
import { useFolderVault } from "../hooks/useFolderVault";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss";
import { isValidRoomId, type CollabUser, type PeerInfo } from "../lib/collab";
import { inviteUrl } from "../lib/folderInvite";
import { sharePage, sharedFolderFor, sharedPageOf, stopSharingFolder, stopSharingPage } from "../lib/folderTree";
import { setFolderRoom, type Folder, type NoteMeta } from "../lib/mistlib";
import { isImeComposing } from "../lib/util";
import { roomRevoked } from "../lib/vault/indexMetadata";
import { FolderVaultPanel, StopSharingButton } from "./FolderActions";
import { Icon } from "./Icon";
import "../styles/share-popover.css";

export type ShareTarget = { kind: "note" | "folder"; id: string };

export interface SharePopoverProps {
  target: ShareTarget;
  anchor: DOMRect;
  notes: NoteMeta[];
  folders: Folder[];
  onRetarget(target: ShareTarget): void;
  onClose(): void;
  onChanged(): void;
  onStopFailed(): void;
  beforeRevoke(folder: Folder): void;
  user: CollabUser;
  onUpdateUser(user: CollabUser): void;
  peers: PeerInfo[];
}

export function SharePopover(props: SharePopoverProps) {
  const trigger = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  return <SharePopoverContent key={`${props.target.kind}:${props.target.id}`} {...props} trigger={trigger.current} />;
}

function SharePopoverContent({
  target, anchor, notes, folders, onRetarget, onClose, onChanged, onStopFailed, beforeRevoke,
  user, onUpdateUser, peers, trigger,
}: SharePopoverProps & { trigger: HTMLElement | null }) {
  const t = useT();
  const { language, resolvedTheme } = useAppSettings();
  const ref = useRef<HTMLDivElement>(null);
  const note = target.kind === "note" ? notes.find(item => item.id === target.id) : undefined;
  const folder = target.kind === "folder" ? folders.find(item => item.id === target.id) : undefined;
  const hasTarget = !!(note || folder);
  const scope = sharedFolderFor(folders, note?.folderId ?? folder?.id ?? null);
  const sharedPage = scope && sharedPageOf(scope, notes, folders);
  const direct = scope && (scope.id === folder?.id || sharedPage === note?.id) ? scope : undefined;
  const roomId = direct?.roomId;
  const { vault, waitingForRestore } = useFolderVault(roomId, !!roomId);
  const link = roomId ? inviteUrl(roomId, note?.id ?? null, vault?.getView().config) : "";
  const [joinId, setJoinId] = useState("");
  const [error, setError] = useState("");
  const [copyFeedback, setCopyFeedback] = useState<{ value: string; copied: boolean } | null>(null);
  const [name, setName] = useState(user.name);

  usePopoverDismiss(ref, hasTarget, () => {
    if (ref.current?.contains(document.activeElement)) trigger?.focus();
    onClose();
  });

  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, [hasTarget, scope?.id, direct?.id]);

  const { top, bottom, left } = anchor;
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const fit = () => {
      const { innerWidth, innerHeight } = window;
      const below = bottom + 6;
      const above = top - 6 - panel.offsetHeight;
      const preferred = below + panel.offsetHeight > innerHeight - 8 && above >= 8 ? above : below;
      panel.style.top = `${Math.max(8, Math.min(preferred, innerHeight - panel.offsetHeight - 8))}px`;
      panel.style.left = `${Math.max(8, Math.min(left, innerWidth - panel.offsetWidth - 8))}px`;
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(panel);
    window.addEventListener("resize", fit);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [hasTarget, top, bottom, left]);

  useEffect(() => setName(user.name), [user.name]);
  useEffect(() => {
    if (!copyFeedback) return;
    const timer = window.setTimeout(() => setCopyFeedback(null), 1500);
    return () => window.clearTimeout(timer);
  }, [copyFeedback]);

  function start() {
    if (note) {
      setError("");
      try {
        sharePage(note);
      } catch {
        setError(t("share.changeFailed"));
      }
      onChanged();
    } else if (folder) {
      setRoom(folder, folder.roomId ?? crypto.randomUUID());
    }
  }

  function setRoom(item: Folder, id: string) {
    if (roomRevoked(id)) {
      setError(t("folderShare.revokedRoom"));
      return;
    }
    let saved: Folder | undefined;
    try {
      saved = setFolderRoom(item.id, id).find(candidate => candidate.roomId === id && candidate.shared);
    } catch {
      setError(t("share.changeFailed"));
      return;
    }
    if (!saved) {
      setError(t("share.changeFailed"));
      return;
    }
    setJoinId("");
    setError("");
    onChanged();
    if (saved.id !== item.id) onRetarget({ kind: "folder", id: saved.id });
  }

  function stop() {
    if (!direct || waitingForRestore) return;
    const stopSharing = sharedPage ? stopSharingPage : stopSharingFolder;
    let stopped: boolean;
    try {
      stopped = stopSharing(direct.id, beforeRevoke);
    } catch {
      onChanged();
      onStopFailed();
      return;
    }
    if (!stopped) {
      onStopFailed();
      return;
    }
    onChanged();
    if (folder && sharedPage) onClose();
  }

  function join() {
    if (!folder || scope) return;
    const id = joinId.trim();
    if (!isValidRoomId(id)) {
      setError(t("folderShare.invalidRoomId"));
      return;
    }
    setRoom(folder, id);
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyFeedback({ value, copied: true });
    } catch {
      setCopyFeedback({ value, copied: false });
    }
  }

  function commitName() {
    const trimmed = name.trim();
    if (trimmed && trimmed !== user.name) onUpdateUser({ ...user, name: trimmed });
    else setName(user.name);
  }

  if (!hasTarget) return null;

  const copiedLink = copyFeedback?.copied && copyFeedback.value === link;
  const linkLabel = t("collabButton.copyLink");
  const joinLabel = t("share.join");
  return createPortal(
    <div class="share-popover" ref={ref} tabIndex={-1} role="dialog" aria-label={t("share.start")}
      style={{ colorScheme: resolvedTheme }} onClick={event => event.stopPropagation()}>
      {direct ? (
        <>
          <div class="share-popover-heading">
            <Icon name={note ? "note" : "folder"} size={16} />
            <strong>{note?.title ?? folder?.name}</strong>
            <StopSharingButton waitingForRestore={waitingForRestore} onStop={stop} />
          </div>
          <div class="share-popover-link">
            <input class="share-popover-input" readOnly value={link} aria-label={t("share.inviteLink")}
              onFocus={event => event.currentTarget.select()} onClick={event => event.currentTarget.select()} />
            <button type="button" class="icon-btn" onClick={() => void copy(link)} disabled={!link}
              title={linkLabel} aria-label={linkLabel}>
              <Icon name={copiedLink ? "check" : "content-copy"} size={16} />
            </button>
          </div>
          {vault && roomId && (
            <details key={roomId} class="share-popover-details">
              <summary>{t("share.vault")}</summary>
              <FolderVaultPanel vault={vault} locale={language} waitingForRestore={waitingForRestore}
                copied={!!copyFeedback?.copied && copyFeedback.value === vault.getView().room}
                onCopyRoom={(_event, value) => void copy(value)} />
            </details>
          )}
          {copyFeedback && (
            <span class={copyFeedback.copied ? "share-popover-announcement" : "share-popover-error"} role="status">
              {t(copyFeedback.copied ? "share.copied" : "share.copyFailed")}
            </span>
          )}
          <details class="share-popover-details">
            <summary>{t("share.participants")}</summary>
            <label class="share-popover-setting">
              <span>{t("collabButton.displayName")}</span>
              <input class="share-popover-input" value={name} maxLength={40}
                onInput={event => setName(event.currentTarget.value)} onBlur={commitName}
                onKeyDown={event => {
                  if (event.key === "Enter" && !isImeComposing(event)) {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }} />
            </label>
            <label class="share-popover-setting">
              <span>{t("collabButton.cursorColor")}</span>
              <input class="share-popover-color" type="color" value={user.color}
                onInput={event => onUpdateUser({ ...user, color: event.currentTarget.value })} />
            </label>
          </details>
          {peers.length > 0 && (
            <ul class="share-popover-peers" aria-label={t("collabButton.peersConnected", { count: peers.length })}>
              {peers.map(peer => <li key={peer.clientId}>
                <span class="share-popover-peer-dot" aria-hidden="true" style={{ backgroundColor: peer.color }} />
                {peer.name}
              </li>)}
            </ul>
          )}
        </>
      ) : scope ? (
        <button type="button" class="share-popover-button"
          onClick={() => onRetarget({ kind: "folder", id: scope.id })}>
          <Icon name="folder" size={16} />
          {t("share.inherited", { name: scope.name })}
          <Icon name="chevron-right" size={16} />
        </button>
      ) : (
        <>
          <button type="button" class="share-popover-button share-popover-start" onClick={start}>
            {t("share.start")}
          </button>
          {folder && <details class="share-popover-details">
            <summary>{joinLabel}</summary>
            <div class="share-popover-link">
              <input class="share-popover-input" value={joinId} placeholder={t("share.inviteId")}
                aria-label={t("share.inviteId")} onInput={event => {
                  setJoinId(event.currentTarget.value);
                  setError("");
                }} onKeyDown={event => {
                  if (event.key === "Enter" && !isImeComposing(event)) {
                    event.preventDefault();
                    if (joinId.trim()) join();
                  }
                }} />
              <button type="button" class="icon-btn" onClick={join} disabled={!joinId.trim()}
                title={joinLabel} aria-label={joinLabel}>
                <Icon name="arrow-forward" size={16} />
              </button>
            </div>
          </details>}
        </>
      )}
      {error && <span class="share-popover-error" role="status">{error}</span>}
    </div>,
    document.body,
  );
}
