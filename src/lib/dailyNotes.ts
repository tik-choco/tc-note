// Which notes are daily notes, weekly notes or templates. Daily ids keep the
// format the "today" button has always used, so existing notes stay linked.
import { createLocalStore, isRecord } from "./localStore";
import { currentDeviceId } from "./deviceId";
import type { Folder, NoteMeta } from "./mistlib";

export type PeriodicKind = "daily" | "weekly";
export interface TemplateSettings {
  folderId: string | null;
  daily: string | null;
  weekly: string | null;
}

export const templateSettings = createLocalStore<TemplateSettings>("tc-note:templates", raw => {
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return isRecord(raw)
    ? { folderId: text(raw.folderId), daily: text(raw.daily), weekly: text(raw.weekly) }
    : { folderId: null, daily: null, weekly: null };
}, "value");

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function dateKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** ISO 8601 week: weeks start on Monday and belong to the year of their Thursday. */
export function isoWeek(date: Date): { year: number; week: number } {
  const thursday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  thursday.setDate(thursday.getDate() + 3 - ((thursday.getDay() + 6) % 7));
  const year = thursday.getFullYear();
  const dayOfYear = Math.round((Date.UTC(year, thursday.getMonth(), thursday.getDate()) - Date.UTC(year, 0, 1)) / 86_400_000);
  return { year, week: Math.floor(dayOfYear / 7) + 1 };
}

export function weekKey(date: Date): string {
  const { year, week } = isoWeek(date);
  return `${year}-W${pad(week)}`;
}

export function dailyNoteId(date: Date): string {
  return `daily-${currentDeviceId()}-${dateKey(date)}`;
}

export function weeklyNoteId(date: Date): string {
  return `weekly-${currentDeviceId()}-${weekKey(date)}`;
}

export function periodicKind(id: string): PeriodicKind | null {
  if (/^daily-.+-\d{4}-\d{2}-\d{2}$/.test(id)) return "daily";
  if (/^weekly-.+-\d{4}-W\d{2}$/.test(id)) return "weekly";
  return null;
}

const TEMPLATE_FOLDER_NAMES = new Set(["テンプレート", "Templates"]);

export function templateFolder(folders: readonly Folder[]): Folder | undefined {
  const { folderId } = templateSettings.get();
  return folders.find(folder => folder.id === folderId) ??
    folders.find(folder => folder.parentId === null && TEMPLATE_FOLDER_NAMES.has(folder.name));
}

export function isTemplateNote(note: Pick<NoteMeta, "folderId">, folders: readonly Folder[]): boolean {
  return note.folderId !== null && note.folderId === templateFolder(folders)?.id;
}
