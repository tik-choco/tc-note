import type { Entry } from "../../i18n";

/** One string in every supported language, kept together so a feature's copy lives in one file. */
export interface ModuleEntry {
  ja: Entry;
  en: Entry;
  zh: Entry;
  zhHant: Entry;
  es: Entry;
  fr: Entry;
  de: Entry;
  ko: Entry;
  pt: Entry;
}
export type ModuleDict = Record<string, ModuleEntry>;
export type ModuleLocale = Exclude<keyof ModuleEntry, "ja" | "en">;
