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
export const LANGUAGES: Language[] = ["ja", "en", "zh", "zh-CN", "zh-TW", "es", "fr", "de", "ko", "pt"];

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
  return typeof value === "string" && (LANGUAGES as string[]).includes(value);
}

export function isAppSettings(value: unknown): value is AppSettings {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  return isTheme(s.theme) && isLanguage(s.language);
}

export function loadAppSettings(): AppSettings {
  const revision = readAppSettingsRevision();
  return revision ? { theme: revision.theme, language: revision.language } : DEFAULT_APP_SETTINGS;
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
