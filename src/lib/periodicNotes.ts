import { loadAppSettings } from "./appSettings";
import { addCalendarDays, startOfCalendarWeek } from "./calendar";
import { dailyNoteId, dateKey, templateFolder, templateSettings, weekKey, weeklyNoteId, type PeriodicKind } from "./dailyNotes";
import { translate } from "./i18n";
import { calendarStrings } from "./locales/modules/calendar";
import { createFolder, createNote, deleteNote, listFolders, listNotes, loadNote, saveNote } from "./mistlib";
import { getNoteIcon, setNoteIcon } from "./noteIcons";

const icons = { daily: "📅", weekly: "🗓️" };
const templateKeys = { daily: "calendar.dailyTemplate", weekly: "calendar.weeklyTemplate" } as const;
const pending = new Map<string, Promise<string>>();

function openOnce(key: string, open: () => Promise<string>, lockKey = key): Promise<string> {
  const existing = pending.get(key);
  if (existing) return existing;
  const task = Promise.resolve().then(() => {
    const locks = globalThis.navigator?.locks;
    return locks ? locks.request(`tc-note:periodic:${lockKey}`, open) : open();
  }).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

export function fillPeriodicTemplate(markdown: string, kind: PeriodicKind, date: Date): string {
  const monday = startOfCalendarWeek(date);
  const sunday = addCalendarDays(monday, 6);
  const shortDate = (day: Date) => `${day.getMonth() + 1}/${day.getDate()}`;
  const values: Record<string, string> = {
    date: dateKey(date),
    week: weekKey(date).slice(-3),
    range: `${shortDate(monday)}–${shortDate(sunday)}`,
    title: kind === "daily" ? dateKey(date) : weekKey(date),
  };
  return markdown.replace(/\{\{(date|week|range|title)\}\}/g, (_, key: string) => values[key]);
}

export function openPeriodic(
  kind: PeriodicKind, date: Date, options: { onChanged?(): void } = {},
): Promise<string> {
  const id = kind === "daily" ? dailyNoteId(date) : weeklyNoteId(date);
  const title = kind === "daily" ? dateKey(date) : weekKey(date);
  const day = new Date(date);
  return openOnce(id, async () => {
    const notes = listNotes();
    if (notes.some(note => note.id === id)) return id;

    const folder = templateFolder(listFolders());
    const templateId = templateSettings.get()[kind];
    const template = notes.find(note => note.id === templateId && note.folderId === folder?.id);
    const body = template ? await loadNote(template.id) : "";
    if (listNotes().some(note => note.id === id)) return id;

    createNote(id, title);
    try {
      if (template && body.trim()) {
        // Reserve the id first so the guarded save cannot overwrite intervening edits.
        const created = listNotes().find(note => note.id === id);
        if (!created) throw new Error("Periodic note was removed during creation");
        if (created.cid !== null || created.title !== title) return id;
        try {
          await saveNote(id, title, fillPeriodicTemplate(body, kind, day), created);
        } catch (error) {
          const current = listNotes().find(note => note.id === id);
          if (current && (current.cid !== created.cid || current.title !== created.title ||
            current.updatedAt !== created.updatedAt)) return id;
          if (current) deleteNote(id);
          throw error;
        }
      }
      const icon = template && getNoteIcon(template.id);
      if (icon) setNoteIcon(id, icon);
      return id;
    } finally {
      options.onChanged?.();
    }
  });
}

export function openTemplate(kind: PeriodicKind): Promise<string> {
  return openOnce(`template:${kind}`, async () => {
    const { language } = loadAppSettings();
    const folders = listFolders();
    const names = Object.values(calendarStrings["calendar.templateFolder"]);
    const folder = templateFolder(folders) ??
      folders.find(candidate => candidate.parentId === null && names.some(name => name === candidate.name)) ??
      createFolder(translate(language, "calendar.templateFolder"));
    if (templateSettings.get().folderId !== folder.id) {
      templateSettings.update(settings => ({ ...settings, folderId: folder.id }));
    }

    const savedId = templateSettings.get()[kind];
    const titles = Object.values(calendarStrings[templateKeys[kind]]);
    const existing = listNotes().find(note => note.folderId === folder.id &&
      (savedId ? note.id === savedId : titles.some(title => title === note.title)));
    if (existing) {
      if (savedId !== existing.id) templateSettings.update(settings => ({ ...settings, [kind]: existing.id }));
      return existing.id;
    }

    const title = translate(language, templateKeys[kind]);
    const heading = translate(language, "calendar.templateHeading");
    const markdown = kind === "daily" ? `{{week}}\n\n## ${heading}\n` : `{{range}}\n\n## ${heading}\n`;
    const id = crypto.randomUUID();
    await saveNote(id, title, markdown, undefined, folder.id);
    templateSettings.update(settings => ({ ...settings, [kind]: id }));
    setNoteIcon(id, icons[kind]);
    return id;
  }, "templates");
}
