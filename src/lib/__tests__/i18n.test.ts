import { describe, it, expect } from "vitest";
import { translate, translationKeys } from "../i18n";
import { LANGUAGES } from "../appSettings";
import { zh } from "../locales/zh";
import { zhHant } from "../locales/zh-Hant";
import { LANGUAGE_LABELS } from "../../components/LanguagePicker";
import { es } from "../locales/es";
import { fr } from "../locales/fr";
import { de } from "../locales/de";
import { ko } from "../locales/ko";
import { pt } from "../locales/pt";

// A superset of every interpolation field any Entry function reads, so every
// key can be rendered in every language to prove none throws or returns blank.
const SAMPLE_PARAMS = {
  count: 2,
  name: "Sample",
  title: "Release preparation",
  detail: "detail",
  n: 1,
  model: "gpt-4o",
  imported: 3,
  skipped: 1,
  time: "12:00",
  formats: ".md, .bib",
  error: "boom",
  shortcut: "Alt+N",
  a: 1,
  b: 2,
};

describe("i18n coverage", () => {
  const dictionaries = { "zh-CN": zh, "zh-TW": zhHant, es, fr, de, ko, pt };

  for (const lang of LANGUAGES) {
    it(`renders every key in "${lang}" as a non-empty string`, () => {
      for (const key of translationKeys) {
        const out = translate(lang, key, SAMPLE_PARAMS);
        expect(typeof out, `${lang} / ${key} should be a string`).toBe("string");
        expect(out.length, `${lang} / ${key} is empty`).toBeGreaterThan(0);
        if (lang !== "ja" && lang !== "en") {
          const entry = dictionaries[lang][key];
          expect(out, `${lang} / ${key}`).toBe(typeof entry === "function" ? entry(SAMPLE_PARAMS) : entry);
        }
      }
    });
  }

  // Compare the dictionaries directly so English fallback cannot hide missing keys.
  const baseKeys = [...translationKeys].sort();
  for (const [lang, dictionary] of Object.entries(dictionaries)) {
    it(`matches the base dictionary's key set in "${lang}"`, () => {
      expect(Object.keys(dictionary).sort()).toEqual(baseKeys);
    });
  }

  it("uses a distinct dictionary for each locale beyond the Japanese and English base", () => {
    const entries = Object.values(dictionaries);
    expect(new Set(entries).size).toBe(entries.length);
  });

  it("renders Traditional Chinese on the welcome screen and in the editor", () => {
    expect(translate("zh-TW", "onboarding.welcome.title")).toBe("歡迎使用 TC Note！");
    expect(translate("zh-TW", "appSettings.language")).toBe("語言");
    expect(translate("zh-TW", "noteList.selectedCount", { count: 2 })).toBe("已選擇 2 項");
    expect(translate("zh-CN", "appSettings.language")).toBe("语言");
  });

  it("keeps picker labels unique and names both Chinese scripts", () => {
    const labels = LANGUAGES.map(lang => LANGUAGE_LABELS[lang]);
    expect(new Set(labels.map(label => label.normalize("NFKC").trim())).size).toBe(labels.length);
    expect(labels.filter(label => label.startsWith("中文"))).toEqual(["中文（简体）", "中文（繁體）"]);
    expect(LANGUAGES).not.toContain("zh");
  });
});
