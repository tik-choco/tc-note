import { Lexer, type Tokens } from "marked";

export type MeetingShareScope = "decisions" | "summary" | "full";

const decisionHeadings = new Set([
  "決定事項", "決定したこと", "決定", "decisions", "decisions made", "key decisions",
  "决议", "决定事项", "決議", "decisiones", "décisions", "beschlüsse",
  "entscheidungen", "결정 사항", "결정사항", "decisões",
]);
const summaryHeadings = new Set([
  "要約", "会議の要約", "会議要約", "概要", "summary", "meeting summary",
  "摘要", "总结", "總結", "resumen", "résumé", "synthèse", "zusammenfassung", "요약", "resumo",
]);

/** Extracts shareable sections from the current note so edits appear in the preview. */
export function meetingShareOptions(markdown: string): Record<MeetingShareScope, string> {
  const decisions: string[] = [];
  const summariesAndDecisions: string[] = [];
  let kind: "decisions" | "summary" | undefined;
  let heading = "";
  let body = "";
  let hasSummary = false;

  function finishSection() {
    if (!kind || !body.trim()) return;
    const section = (heading + body).trim();
    if (kind === "decisions") decisions.push(section);
    else hasSummary = true;
    summariesAndDecisions.push(section);
  }

  for (const token of Lexer.lex(markdown)) {
    if (token.type === "heading") {
      finishSection();
      const label = (token as Tokens.Heading).text.trim().toLowerCase().replace(/[:：]$/, "").trim();
      kind = decisionHeadings.has(label) ? "decisions" : summaryHeadings.has(label) ? "summary" : undefined;
      heading = token.raw;
      body = "";
    } else if (kind) {
      body += token.raw;
    }
  }
  finishSection();

  return {
    decisions: decisions.join("\n\n"),
    summary: hasSummary ? summariesAndDecisions.join("\n\n") : "",
    full: markdown,
  };
}
