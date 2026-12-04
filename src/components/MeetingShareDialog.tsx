import { useMemo, useRef, useState } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import { useModalA11y } from "../hooks/useModalA11y";
import { meetingShareOptions, type MeetingShareScope } from "../lib/meetingShare";
import { shareNoteAsArticle } from "../lib/shareArticle";
import { Icon } from "./Icon";

export function MeetingShareDialog({ title, markdown, onShared, onClose }: {
  title: string;
  markdown: string;
  onShared: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const options = useMemo(() => meetingShareOptions(markdown), [markdown]);
  const [scope, setScope] = useState<MeetingShareScope | "">(
    () => options.decisions ? "decisions" : options.summary ? "summary" : "",
  );
  const [sharing, setSharing] = useState(false);
  const [failed, setFailed] = useState(false);
  const publishing = useRef(false);
  const scopeRef = useRef<HTMLSelectElement>(null);
  const modalRef = useModalA11y(close, { initialFocus: () => scopeRef.current });
  const preview = scope ? options[scope] : "";

  function close() {
    if (!publishing.current) onClose();
  }

  async function publish() {
    if (publishing.current || !preview.trim()) return;
    publishing.current = true;
    setSharing(true);
    setFailed(false);
    try {
      await shareNoteAsArticle(title, preview);
    } catch {
      setFailed(true);
      return;
    } finally {
      publishing.current = false;
      setSharing(false);
    }
    onShared();
  }

  return (
    <div class="settings-overlay" onClick={close}>
      <div
        class="settings-modal meeting-share"
        role="dialog"
        aria-modal="true"
        aria-labelledby="meeting-share-title"
        ref={modalRef}
        onClick={(event) => event.stopPropagation()}
      >
        <div class="settings-header">
          <h2 id="meeting-share-title">{t("meetingShare.title")}</h2>
          <button type="button" class="icon-btn" onClick={close} disabled={sharing} aria-label={t("appSettings.close")}>
            <Icon name="close" />
          </button>
        </div>
        <div class="settings-panel">
          <p class="meeting-share-note-title">{title}</p>
          <label>
            {t("meetingShare.scope")}
            <select
              ref={scopeRef}
              value={scope}
              disabled={sharing}
              onChange={(event) => setScope(event.currentTarget.value as MeetingShareScope)}
            >
              <option value="" disabled>{t("meetingShare.chooseScope")}</option>
              <option value="decisions" disabled={!options.decisions}>{t("meetingShare.decisions")}</option>
              <option value="summary" disabled={!options.summary}>{t("meetingShare.summary")}</option>
              <option value="full">{t("meetingShare.full")}</option>
            </select>
          </label>
          <label>
            {t("meetingShare.preview")}
            <textarea readOnly rows={8} value={preview} />
          </label>
          {failed && <p class="meeting-share-error" role="alert">{t("meetingShare.failed")}</p>}
          <div class="app-settings-actions">
            <button type="button" disabled={sharing || !preview.trim()} onClick={publish}>
              {t(sharing ? "meetingShare.sending" : "meetingShare.send")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
