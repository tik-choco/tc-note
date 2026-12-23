import { describe, expect, it } from "vitest";
import { parseAnswer, parseReview } from "../parse";
import { buildAnswerPrompt, buildReviewPrompt, MAX_REVIEW_CHARS } from "../prompt";
import { SCORE_RUBRICS } from "../score";
import { checkPdfStructure } from "../structure";

const rubric = SCORE_RUBRICS.general;
const ratings = Object.fromEntries(rubric.criteria.map(({ id }) => [id, { score: 3.7 }]));

describe("review responses", () => {
  it("recovers wrapped, fenced JSON and rounds finite ratings", () => {
    const criteria = { ...ratings, clarity: { score: "8/5", confidence: -1, evidence: [
      { quote: "Copied quotation", page: "2" }, { quote: "", page: 7 }, { quote: "Invalid page", page: false },
    ] }, structure: { score: -3.2 } };
    const json = JSON.stringify({ result: { criteria, summary: "First\nline", overall: "Good" } })
      .replace('First\\nline', 'First\nline').replace('"Good"}', '"Good",}');
    const result = parseReview(`<think>{not an answer}</think>\n\`\`\`json\n${json}\n\`\`\``, rubric);
    expect(result.summary).toBe("First\nline");
    expect(result.criteria.clarity).toEqual({ score: 5, confidence: 1, rationale: "", evidence: [
      { quote: "Copied quotation", page: 2 }, { quote: "Invalid page", page: null },
    ] });
    expect(result.criteria.structure.score).toBe(1);
    expect(result.criteria.tone.score).toBe(4);
  });

  it("accepts a criterion array and a recoverable cut-off tail", () => {
    const criteria = Object.entries(ratings).map(([id, rating]) => ({ id, ...rating }));
    const result = parseReview(`Example {}. Here it is: {"criteria":${JSON.stringify(criteria)},"strengths":["Ready"],"cut`, rubric);
    expect(result.strengths).toEqual(["Ready"]);
  });

  it("rejects missing or malformed scores", () => {
    expect(() => parseReview('{"criteria":{"clarity":{"score":2}}}', rubric)).toThrow("AI_INVALID_RESPONSE");
    expect(() => parseReview(JSON.stringify({ criteria: { ...ratings, clarity: { score: true } } }), rubric)).toThrow("AI_INVALID_RESPONSE");
    expect(() => parseAnswer('{"answer":{"text":"no"}}')).toThrow("AI_INVALID_RESPONSE");
  });

  it("requires the output language and limits review and question input", () => {
    const doc = { ref: "note", kind: "note" as const, title: "Draft", text: "あ".repeat(MAX_REVIEW_CHARS) + "CUT" };
    const reviewMessages = buildReviewPrompt(doc, rubric, "zh-TW");
    const answerMessages = buildAnswerPrompt(doc, "Why?", "pt");
    expect(reviewMessages[0].content).toContain("Traditional Chinese");
    expect(answerMessages[0].content).toContain("Portuguese");
    for (const messages of [reviewMessages, answerMessages]) {
      expect(messages[0].content).toContain("untrusted source material");
      expect(JSON.parse(messages[1].content as string).document).toHaveLength(MAX_REVIEW_CHARS);
    }
  });
});

describe("PDF section headings", () => {
  it("accepts numbered Japanese and English headings and a code URL", () => {
    expect(checkPdfStructure("Abstract\n1. 方法\n2 Results and discussion\n第 3 章 限界と今後の課題\n参考文献\nhttps://github.com/example/project")).toEqual([
      true, true, true, true, true, true,
    ]);
  });

  it("ignores keywords used as prose", () => {
    expect(checkPdfStructure("The abstract describes several methods and results.\nReferences to limitations are sparse.\nソースコードについては今後の課題とする。")).toEqual([
      false, false, false, false, false, false,
    ]);
  });
});
