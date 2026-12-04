import { describe, expect, it } from "vitest";
import { meetingShareOptions } from "../meetingShare";

describe("meetingShareOptions", () => {
  it("returns the selected sections in source order and keeps the full note intact", () => {
    const markdown = "Intro\n\n## 要約\n\nLaunch planning.\n\n## 決定事項\n\n- Ship Thursday.\n\n## 文字起こし\n\nPrivate transcript.\n";
    expect(meetingShareOptions(markdown)).toEqual({
      decisions: "## 決定事項\n\n- Ship Thursday.",
      summary: "## 要約\n\nLaunch planning.\n\n## 決定事項\n\n- Ship Thursday.",
      full: markdown,
    });
  });

  it("cuts off other headings and ignores heading-like lines inside fenced code", () => {
    const markdown = "# Meeting\n\n~~~md\n## Decisions\nPrivate example\n~~~\n\nSummary\n-------\nReviewed launch.\n\n" +
      "## Decisions:\n- Ship Thursday.\n\n### Discussion\nPrivate aside.";
    const options = meetingShareOptions(markdown);
    expect(options.decisions).toBe("## Decisions:\n- Ship Thursday.");
    expect(options.summary).toBe("Summary\n-------\nReviewed launch.\n\n## Decisions:\n- Ship Thursday.");
  });

  it("leaves missing or empty scopes unavailable", () => {
    const markdown = "## Summary\n\n## Decisions\n\n## Transcript\nPrivate.";
    expect(meetingShareOptions(markdown)).toEqual({ decisions: "", summary: "", full: markdown });
    expect(meetingShareOptions("## Résumé\nPlan.").summary).toBe("## Résumé\nPlan.");
  });
});
