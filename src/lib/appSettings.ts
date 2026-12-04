// General app preferences (theme, UI language), persisted to localStorage.
// Mirrors the pattern used by llmSettings.ts: JSON in localStorage, parsed
// defensively (never trust stored content), immutable update helpers.

import { notifyNoteChange } from "./noteChanges";
import { nextTimestamp, validTimestamp } from "./vault/metadata";

export const APP_SETTINGS_KEY = "tc-note:app-settings";

/** "system" follows the OS's prefers-color-scheme; light/dark are explicit overrides. */
export type Theme = "light" | "dark" | "system";
export type Language = "ja" | "en" | "zh" | "zh-CN" | "zh-TW" | "es" | "fr" | "de" | "ko" | "pt";

/** All UI languages, in the order shown in the language picker. */
export const LANGUAGES = ["ja", "en", "zh-CN", "zh-TW", "es", "fr", "de", "ko", "pt"] as const satisfies readonly Language[];

export interface AppSettings {
  theme: Theme;
  language: Language;
}

export interface AppSettingsRevision extends AppSettings {
  updatedAt: number;
}

// Light is the deliberate default regardless of OS preference — see the
// data-theme override in index.css.
export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: "light",
  language: "ja",
};

function isTheme(value: unknown): value is Theme {
  return value === "light" || value === "dark" || value === "system";
}

function isLanguage(value: unknown): value is Language {
  return value === "zh" || LANGUAGES.some(lang => lang === value);
}

export function isAppSettings(value: unknown): value is AppSettings {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  return isTheme(s.theme) && isLanguage(s.language);
}

/**
 * Picks the UI language for a first visit from the browser's preferred
 * languages (navigator.languages), in order. The first tag we support wins;
 * Japanese is the fallback when none match.
 */
export function languageFromBrowser(preferred: readonly string[] | null | undefined): Language {
  for (const raw of preferred ?? []) {
    if (typeof raw !== "string") continue;
    const parts = raw.trim().toLowerCase().replace(/_/g, "-").split("-");
    const primary = parts[0];
    if (primary === "zh") {
      const rest = parts.slice(1);
      if (rest.some(part => part === "hant" || part === "tw" || part === "hk" || part === "mo")) return "zh-TW";
      return rest.length === 0 ? "zh" : "zh-CN";
    }
    if (isLanguage(primary)) return primary;
  }
  return DEFAULT_APP_SETTINGS.language;
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) return navigator.languages;
  return navigator.language ? [navigator.language] : [];
}

/** Settings for a visitor with nothing saved yet: the UI language follows the browser. */
export function initialAppSettings(preferred: readonly string[] = browserLanguages()): AppSettings {
  return { ...DEFAULT_APP_SETTINGS, language: languageFromBrowser(preferred) };
}

export function loadAppSettings(): AppSettings {
  const revision = readAppSettingsRevision();
  return revision ? { theme: revision.theme, language: revision.language } : initialAppSettings();
}

/** Keeps <html lang> in step with the UI language for assistive tech, spellcheck and fonts. */
export function applyDocumentLanguage(root: { lang: string }, language: Language): void {
  if (root.lang !== language) root.lang = language;
}

export function readAppSettingsRevision(): AppSettingsRevision | null {
  try {
    const raw = localStorage.getItem(APP_SETTINGS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isAppSettings(parsed) ? { theme: parsed.theme, language: parsed.language,
      updatedAt: validTimestamp((parsed as Partial<AppSettingsRevision>).updatedAt) ?
        (parsed as AppSettingsRevision).updatedAt : 0 } : null;
  } catch {
    return null;
  }
}

export function saveAppSettings(settings: AppSettings): void {
  const current = readAppSettingsRevision();
  localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ ...settings, updatedAt: nextTimestamp(current?.updatedAt ?? 0) }));
  notifyNoteChange("local");
}
