import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_SETTINGS_KEY,
  applyDocumentLanguage,
  initialAppSettings,
  languageFromBrowser,
  loadAppSettings,
  saveAppSettings,
} from "../appSettings";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: key => data.get(key) ?? null,
    key: index => [...data.keys()][index] ?? null,
    removeItem: key => { data.delete(key); },
    setItem: (key, value) => { data.set(key, String(value)); },
  };
}

describe("languageFromBrowser", () => {
  it.each([
    [["en-US"], "en"],
    [["en"], "en"],
    [["fr-CA"], "fr"],
    [["de-DE"], "de"],
    [["es-419"], "es"],
    [["ko-KR"], "ko"],
    [["pt-BR"], "pt"],
    [["ja-JP"], "ja"],
    [["zh-TW"], "zh-TW"],
    [["zh-HK"], "zh-TW"],
    [["zh-Hant"], "zh-TW"],
    [["zh-Hant-CN"], "zh-TW"],
    [["zh-CN"], "zh-CN"],
    [["zh-SG"], "zh-CN"],
    [["zh-Hans"], "zh-CN"],
    [["zh"], "zh"],
    [["en_GB"], "en"],
  ] as const)("maps %j to %s", (preferred, expected) => {
    expect(languageFromBrowser(preferred)).toBe(expected);
  });

  it("uses the first supported language in preference order", () => {
    expect(languageFromBrowser(["xx-YY", "it-IT", "fr-FR", "en-US"])).toBe("fr");
  });

  it("falls back to Japanese when nothing is supported or nothing is given", () => {
    expect(languageFromBrowser(["it-IT", "ru"])).toBe("ja");
    expect(languageFromBrowser([])).toBe("ja");
    expect(languageFromBrowser(undefined)).toBe("ja");
  });

  it("keeps the default theme for a first visit", () => {
    expect(initialAppSettings(["en-US"])).toEqual({ theme: "light", language: "en" });
  });
});

describe("loadAppSettings language", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("follows the browser when nothing is saved", () => {
    vi.stubGlobal("navigator", { languages: ["zh-TW", "en"], language: "zh-TW" });
    expect(loadAppSettings().language).toBe("zh-TW");
  });

  it("lets a saved choice win over the browser", () => {
    vi.stubGlobal("navigator", { languages: ["en-US"], language: "en-US" });
    saveAppSettings({ theme: "dark", language: "ja" });
    expect(loadAppSettings()).toEqual({ theme: "dark", language: "ja" });
  });

  it("ignores an unreadable saved value and falls back to the browser", () => {
    vi.stubGlobal("navigator", { languages: ["ko-KR"], language: "ko-KR" });
    localStorage.setItem(APP_SETTINGS_KEY, "{not json");
    expect(loadAppSettings().language).toBe("ko");
  });
});

describe("applyDocumentLanguage", () => {
  it("updates the root lang attribute when the language changes", () => {
    const root = { lang: "ja" };
    applyDocumentLanguage(root, "en");
    expect(root.lang).toBe("en");
    applyDocumentLanguage(root, "zh-TW");
    expect(root.lang).toBe("zh-TW");
  });
});
