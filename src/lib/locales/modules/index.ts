import type { Entry } from "../../i18n";
import { calendarStrings } from "./calendar";
import { filesStrings } from "./files";
import { panesStrings } from "./panes";
import { pcFolderStrings } from "./pcFolder";
import { pdfStrings } from "./pdf";
import { recoveryStrings } from "./recovery";
import { relatedStrings } from "./related";
import { scoreStrings } from "./score";
import { shareStrings } from "./share";
import { studyStrings } from "./study";
import type { ModuleEntry, ModuleLocale } from "./types";

export const moduleStrings = {
  ...filesStrings,
  ...shareStrings,
  ...calendarStrings,
  ...relatedStrings,
  ...recoveryStrings,
  ...scoreStrings,
  ...pcFolderStrings,
  ...pdfStrings,
  ...studyStrings,
  ...panesStrings,
};

export type ModuleKey = keyof typeof moduleStrings;

/** Adds the per-feature strings to one of the per-language dictionaries. */
export function withModules<K extends string>(base: Record<K, Entry>, locale: ModuleLocale): Record<K | ModuleKey, Entry> {
  const extra = Object.fromEntries(
    Object.entries<ModuleEntry>(moduleStrings).map(([key, entry]) => [key, entry[locale]]),
  );
  return { ...base, ...extra } as Record<K | ModuleKey, Entry>;
}
