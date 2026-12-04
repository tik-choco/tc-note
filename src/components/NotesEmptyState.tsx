import type { TranslationKey } from "../lib/i18n";
import { formatShortcut } from "../lib/shortcuts";
import { Icon } from "./Icon";

/** The global new-note shortcut (registered in app.tsx), as shown to users. */
export const NEW_NOTE_SHORTCUT = "Alt+N";

/**
 * First-run guide shown in the editor while there are no notes at all: one
 * sentence on what the app is for, actions to create or import a note, and
 * the keyboard shortcut for creating a note. Renders nothing once a note exists.
 *
 * Takes `t` as a prop instead of calling useT() so it stays a pure function
 * of its props.
 */
export function NotesEmptyState(props: {
  noteCount: number;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  onCreateNote: () => void;
  onImportMarkdown: () => void;
}) {
  const { noteCount, t, onCreateNote } = props;
  if (noteCount > 0) return null;
  return (
    <div class="sidebar-empty-hint">
      <span class="sidebar-empty-hint-icon" aria-hidden="true">
        <Icon name="edit" size={22} />
      </span>
      <p>{t("sidebar.emptyState.purpose")}</p>
      <button type="button" class="sidebar-empty-hint-create" onClick={onCreateNote}>
        <Icon name="add" size={16} />
        {t("sidebar.emptyState.create")}
      </button>
      <button type="button" class="sidebar-empty-hint-import" onClick={props.onImportMarkdown}>
        <Icon name="upload" size={16} />
        {t("sidebar.emptyState.importMarkdown")}
      </button>
      <p class="sidebar-empty-hint-shortcut">{t("sidebar.emptyState.shortcut", { shortcut: formatShortcut(NEW_NOTE_SHORTCUT) })}</p>
    </div>
  );
}
