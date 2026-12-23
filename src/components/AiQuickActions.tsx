import { useT } from "../hooks/useAppSettings";
import { Icon } from "./Icon";
import "../styles/small-popovers.css";

export function AiQuickActions({ onRun, disabled }: {
  onRun(prompt: string): void;
  disabled: boolean;
}) {
  const t = useT();
  const actions = [
    {
      label: t("share.aiSummary"),
      prompt: t("share.aiSummaryPrompt"),
      icon: <Icon name="list" size={16} />,
    },
    {
      label: t("share.aiChecklist"),
      prompt: t("share.aiChecklistPrompt"),
      icon: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
        stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="m3 6 2 2 3-4m-5 11 2 2 3-4m4-6h9m-9 9h9" />
      </svg>,
    },
    {
      label: t("share.aiTranslate"),
      prompt: t("share.aiTranslatePrompt"),
      icon: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
        stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M3 6h11m-5-3v3m3 0c-1 5-4 8-9 10m2-7c1 3 4 5 7 6m1 6 4-10 4 10m-7-3h6" />
      </svg>,
    },
  ];

  return (
    <div class="ai-quick-actions" role="group" aria-label={t("share.aiActions")}>
      {actions.map(({ label, prompt, icon }) => (
        <button key={label} type="button" class="ai-quick-action" title={label} aria-label={label}
          disabled={disabled} onClick={() => onRun(prompt)}>
          {icon}
        </button>
      ))}
    </div>
  );
}
