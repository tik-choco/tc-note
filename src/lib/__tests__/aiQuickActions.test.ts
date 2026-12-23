import type { JSX, VNode } from "preact";
import { describe, expect, it, vi } from "vitest";
import { AiQuickActions } from "../../components/AiQuickActions";
import { translate, type TranslationKey } from "../i18n";

vi.mock("../../hooks/useAppSettings", () => ({
  useT: () => (key: TranslationKey) => translate("ja", key),
}));

type Action = VNode<JSX.ButtonHTMLAttributes<HTMLButtonElement>>;

describe("AI quick actions", () => {
  it("labels the three buttons and sends the corresponding localized prompts", () => {
    const onRun = vi.fn();
    const buttons = AiQuickActions({ onRun, disabled: false }).props.children as Action[];
    expect(buttons.map(button => button.props.title)).toEqual(["要約", "チェックリスト化", "翻訳"]);

    for (const button of buttons) {
      expect(button.type).toBe("button");
      expect(button.props["aria-label"]).toBe(button.props.title);
      (button.props.onClick as () => void)();
    }
    expect(onRun.mock.calls.flat()).toEqual([
      translate("ja", "share.aiSummaryPrompt"),
      translate("ja", "share.aiChecklistPrompt"),
      translate("ja", "share.aiTranslatePrompt"),
    ]);
  });

  it("disables all actions while unavailable", () => {
    const buttons = AiQuickActions({ onRun: vi.fn(), disabled: true }).props.children as Action[];
    expect(buttons.every(button => button.props.disabled)).toBe(true);
  });
});
