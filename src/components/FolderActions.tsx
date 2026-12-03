import type { JSX } from "preact";
import { vaultMessage, type ScopeVault } from "@tik-choco/mistvault";
import { ScopeVaultPanel } from "@tik-choco/mistvault/preact";
import { useT } from "../hooks/useAppSettings";
import { useFolderVault } from "../hooks/useFolderVault";
import type { Folder } from "../lib/mistlib";
import { Icon } from "./Icon";

export function FolderVaultPanel({ vault, locale, waitingForRestore, onCopyRoom, copied }: {
  vault: ScopeVault;
  locale: string;
  waitingForRestore: boolean;
  copied: boolean;
  onCopyRoom: (e: JSX.TargetedMouseEvent<HTMLButtonElement>, room: string) => void;
}) {
  const t = useT();
  if (!waitingForRestore) return <ScopeVaultPanel vault={vault} locale={locale} />;
  const view = vault.getView();
  const reason = t("folderShare.waitForRestore");
  const busy = view.mode === "off" || view.status === "restoring" || view.status === "saving";
  return <section class="mv-panel mv-stack" aria-label={vaultMessage(locale, "title")}>
    <h2>{vaultMessage(locale, "title")}</h2>
    <div class="mv-status-text" role="status" data-state={view.status}>
      <strong>{vaultMessage(locale, `status_${view.status}`)}</strong>
      {view.error && <span class="mv-error">{view.error}</span>}
    </div>
    <div class="mv-actions">
      <button type="button" disabled={busy} onClick={() => void vault.saveNow()}>{vaultMessage(locale, "save")}</button>
      <button type="button" disabled={busy} onClick={() => void vault.restoreNow()}>{vaultMessage(locale, "restore")}</button>
    </div>
    <label>{vaultMessage(locale, "mode")}
      <select disabled title={reason} aria-description={reason}><option>{vaultMessage(locale, view.mode)}</option></select>
    </label>
    {view.mode !== "off" && <div class="mv-room">
      <div class="mv-room-row">
        <label>{vaultMessage(locale, "room")}
          <input readOnly value={view.room} placeholder={vaultMessage(locale, "roomPending")} onFocus={e => e.currentTarget.select()} />
        </label>
        <button type="button" disabled={!view.room} onClick={e => onCopyRoom(e, view.room)}>{vaultMessage(locale, copied ? "copied" : "copy")}</button>
      </div>
      <p class="mv-muted mv-hint">{vaultMessage(locale, "scopeRoomHint")}</p>
    </div>}
    <p class="collab-hint">{reason}</p>
  </section>;
}

export function StopSharingButton({ waitingForRestore, onStop }: { waitingForRestore: boolean; onStop: () => void }) {
  const t = useT();
  const reason = waitingForRestore ? t("folderShare.waitForRestore") : undefined;
  return <>
    <button type="button" class="collab-leave" disabled={waitingForRestore} title={reason}
      onClick={e => {
        e.stopPropagation();
        if (window.confirm(t("folderShare.disableConfirm"))) onStop();
      }}>
      {t("folderShare.disable")}
    </button>
    {reason && <p class="collab-hint">{reason}</p>}
  </>;
}

export function FolderDeleteButton({ folder, onDelete }: {
  folder: Folder;
  onDelete: (id: string, name: string, e: JSX.TargetedMouseEvent<HTMLButtonElement>) => void;
}) {
  const t = useT();
  const { waitingForRestore } = useFolderVault(folder.roomId, true);
  const reason = waitingForRestore ? t("folderShare.waitForRestore") : undefined;
  return <button type="button" class="delete folder-delete" disabled={waitingForRestore}
    onClick={e => onDelete(folder.id, folder.name, e)} aria-label={t("sidebar.deleteFolder")}
    aria-description={reason} title={reason ?? t("sidebar.deleteFolder")}>
    <Icon name="delete" size={15} />
  </button>;
}
