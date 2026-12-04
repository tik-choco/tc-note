import { useAppSettings, useT } from "../hooks/useAppSettings";
import { LANGUAGES, type Language } from "../lib/appSettings";

// Each language is shown in its own name (autonym) so it's recognizable no
// matter the current UI language — the standard pattern for language pickers,
// and it avoids an N×N matrix of translated language names.
export const LANGUAGE_LABELS: Record<(typeof LANGUAGES)[number], string> = {
  ja: "日本語",
  en: "English",
  "zh-CN": "中文（简体）",
  "zh-TW": "中文（繁體）",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  ko: "한국어",
  pt: "Português",
};

export function LanguagePicker({ id }: { id: string }) {
  const { language, setLanguage } = useAppSettings();
  const t = useT();

  return (
    <>
      <label class="app-settings-label" for={id}>{t("appSettings.language")}</label>
      <select
        id={id}
        class="app-settings-select"
        value={language === "zh" ? "zh-CN" : language}
        onChange={(e) => setLanguage(e.currentTarget.value as Language)}
      >
        {LANGUAGES.map((opt) => (
          <option value={opt} key={opt}>
            {LANGUAGE_LABELS[opt]}
          </option>
        ))}
      </select>
    </>
  );
}
