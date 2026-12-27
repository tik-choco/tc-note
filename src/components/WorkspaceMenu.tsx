import type { useWindowLayout } from "../hooks/useWindowLayout";
import { useAppSettings, useT } from "../hooks/useAppSettings";
import { MENU_WINDOW_IDS, type WindowId } from "../lib/windowLayout";
import { Icon, type IconName } from "./Icon";
import "../styles/workspace.css";

const WINDOW_ICONS: Record<typeof MENU_WINDOW_IDS[number], IconName> = {
  files: "folder",
  pcfolder: "computer",
  calendar: "calendar",
  similar: "similar",
  graph: "graph",
  note: "note",
  ai: "sparkle",
  history: "history",
  review: "gauge",
};

/** Contents of the workspace menu bar: which windows are open, then the
 * app-wide controls. The bar itself (and dragging it) belongs to WindowShell. */
export function WorkspaceMenu(props: {
  layout: ReturnType<typeof useWindowLayout>;
  labels: Record<WindowId, string>;
  /** The browser may delete local notes on its own. */
  unprotected: boolean;
  onProtect: (anchor: DOMRect) => void;
  onOpenSettings: () => void;
}) {
  const { layout, labels, unprotected, onProtect, onOpenSettings } = props;
  const t = useT();
  const { resolvedTheme, setTheme } = useAppSettings();
  const dark = resolvedTheme === "dark";
  const themeLabel = t(dark ? "editorToolbar.themeToggle.toLight" : "editorToolbar.themeToggle.toDark");

  return (
    <>
      <div class="workspace-toggles" role="group">
        {MENU_WINDOW_IDS.map((id) => (
          <button
            key={id}
            type="button"
            class="workspace-btn"
            aria-pressed={layout.isOpen(id)}
            aria-label={labels[id]}
            title={labels[id]}
            onClick={() => layout.toggle(id)}
          >
            <Icon name={WINDOW_ICONS[id]} size={18} />
          </button>
        ))}
      </div>
      <button type="button" class="workspace-btn" onClick={layout.reset} aria-label={t("window.reset")} title={t("window.reset")}>
        <Icon name="reset" size={15} />
      </button>
      <div class="spacer" />
      {unprotected && (
        <button
          type="button"
          class="workspace-btn workspace-btn--warn"
          onClick={(event) => onProtect(event.currentTarget.getBoundingClientRect())}
          aria-label={t("storageProtection.unprotected")}
          title={t("storageProtection.unprotected")}
        >
          <Icon name="shield" size={18} />
        </button>
      )}
      <button type="button" class="workspace-btn" onClick={() => setTheme(dark ? "light" : "dark")} aria-label={themeLabel} title={themeLabel}>
        <Icon name={dark ? "sun" : "moon"} size={18} />
      </button>
      <button type="button" class="workspace-btn" onClick={onOpenSettings} aria-label={t("settings.title")} title={t("settings.title")}>
        <Icon name="settings" size={18} />
      </button>
    </>
  );
}
