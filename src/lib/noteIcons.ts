// Emoji shown next to a note's title. Kept outside the note index, because the
// note checkpoint and folder-sync schemas reject unknown note fields.
import { createLocalStore, isRecord } from "./localStore";

export const NOTE_ICONS = ["📝", "📅", "🗓️", "📚", "🧪", "💡", "✅", "⚙️", "🔬", "📊", "🗺️", "🎯", "🧠", "🔗", "⭐", "🚀"] as const;

const store = createLocalStore<Record<string, string>>("tc-note:note-icons", raw => {
  if (!isRecord(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] =>
    typeof entry[1] === "string" && entry[1].length > 0 && entry[1].length <= 16));
}, "entries");

export const useNoteIcons = store.use;

export function getNoteIcon(id: string): string | undefined {
  return Object.hasOwn(store.get(), id) ? store.get()[id] : undefined;
}

export function setNoteIcon(id: string, icon: string | null): void {
  store.update(({ [id]: _previous, ...rest }) => (icon ? { ...rest, [id]: icon } : rest));
}
