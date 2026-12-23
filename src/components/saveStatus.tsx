import type { useT } from "../hooks/useAppSettings";
import { Icon } from "./Icon";

/** The save state of the open note, shared by the narrow toolbar and the note
 * window. A plain render function: it holds no state of its own. */
export function saveStatus(t: ReturnType<typeof useT>, status: string, onRetrySave: () => void) {
  const isSaving = status === "saving" || status === "loading";
  const isSaveError = status.startsWith("save-error:");
  const isError = isSaveError || status.startsWith("load-error:");

  // The retry banner is deliberately plain-language; keep the underlying cause
  // reachable (hover/long-press) so a failed save can be diagnosed and reported.
  const errorDetail = isSaveError
    ? t("editorToolbar.status.saveError", { detail: status.slice("save-error:".length) })
    : undefined;
  let displayStatus = "";
  if (status === "saving") displayStatus = t("editorToolbar.status.saving");
  else if (status === "loading") displayStatus = t("editorToolbar.status.loading");
  else if (isSaveError) {
    displayStatus = t("editorToolbar.status.saveRetryMessage");
  } else if (status.startsWith("load-error:")) {
    displayStatus = t("editorToolbar.status.loadError", { detail: status.slice("load-error:".length) });
  }

  return (
    <div class={isSaveError ? "toolbar-save-error" : undefined}>
      {/* Single live region so screen readers announce save-state changes —
          a nested role="alert" would double-announce the error. */}
      <span role="status" aria-live="polite">
        {isSaving && <span class="status">{displayStatus}</span>}
        {isError && <span class="status status--error" title={errorDetail}>{displayStatus}</span>}
        {status === "saved" && (
          <span class="status status--ok" title={t("editorToolbar.status.saved")} aria-label={t("editorToolbar.status.saved")}>
            <Icon name="check" size={15} />
          </span>
        )}
      </span>
      {isSaveError && (
        <button type="button" onClick={onRetrySave}>
          {t("editorToolbar.retrySave")}
        </button>
      )}
    </div>
  );
}
