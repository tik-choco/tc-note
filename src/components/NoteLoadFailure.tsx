import type { useT } from "../hooks/useAppSettings";
import type { NoteLoadFailureInfo } from "../hooks/useNoteSession";

// The note list lives in localStorage and bodies in mistlib's OPFS store, so a
// listed note can lose its body on this device. mistlib then asks its peers.
const UNREACHABLE = /No reachable peers|Block unavailable locally/i;

/** Explains a note whose body could not be loaded, and what can bring it back. */
export function NoteLoadFailure(props: {
  failure: NoteLoadFailureInfo;
  retrying: boolean;
  onRetry: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
  t: ReturnType<typeof useT>;
}) {
  const { failure, t } = props;
  return (
    <section class="note-load-failure">
      <div role="alert">
        <strong>{t("recovery.title", { title: failure.title })}</strong>
        <p>{t(UNREACHABLE.test(failure.detail) ? "recovery.unreachable" : "recovery.failed")}</p>
      </div>
      <ul>
        <li>{t("recovery.stepBackup")}</li>
        <li>{t("recovery.stepElsewhere")}</li>
        <li>{t("recovery.stepKeep")}</li>
      </ul>
      <div class="note-load-failure-actions">
        <button type="button" onClick={props.onRetry} disabled={props.retrying}>
          {t(props.retrying ? "editorToolbar.status.loading" : "editorToolbar.retrySave")}
        </button>
        <button type="button" onClick={props.onOpenSettings}>{t("recovery.openSettings")}</button>
        <button type="button" onClick={props.onClose}>{t("appSettings.close")}</button>
      </div>
      <details>
        <summary>{t("recovery.details")}</summary>
        <code>{failure.detail}</code>
      </details>
    </section>
  );
}
