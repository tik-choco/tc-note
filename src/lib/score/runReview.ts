import { digest } from "lib0/hash/sha256";
import type { UseLlmNetResult } from "../../hooks/useLlmNet";
import { enqueueAiTask } from "../aiTaskQueue";
import type { Language } from "../appSettings";
import { containsQuote, normalizeReviewSource } from "./evidence";
import { parseAnswer, parseReview } from "./parse";
import { buildAnswerPrompt, buildReviewPrompt, MAX_REVIEW_CHARS } from "./prompt";
import { checkScoreSource, SCORE_RUBRICS, type RubricId } from "./score";
import { answerTaskPrefix, reviewTaskKey, saveReview, saveReviewAnswer, type StoredReview } from "./store";
import { checkPdfStructure } from "./structure";
import type { ReviewDoc } from "./types";

type Send = UseLlmNetResult["send"];
const encoder = new TextEncoder();

export function reviewFingerprint(text: string): string {
  return [...digest(encoder.encode(text))].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export function hasReviewText(doc: ReviewDoc): boolean {
  const text = doc.text.slice(0, MAX_REVIEW_CHARS);
  return Boolean((doc.kind === "pdf" ? text.replace(/^\[Page \d+\][\t ]*\r?$/gm, "") : text).trim());
}

export function enqueueReview(send: Send, { ref, kind, title, text }: ReviewDoc, rubricId: RubricId, language: Language) {
  const rubric = kind === "pdf" ? "research" : rubricId;
  const definition = SCORE_RUBRICS[rubric];
  const doc = { ref, kind, title, text };
  const input = text.slice(0, MAX_REVIEW_CHARS);
  return enqueueAiTask({
    kind: "review",
    title,
    noteId: kind === "note" ? ref : undefined,
    dedupeKey: reviewTaskKey(ref),
    retain: false,
    run: async ({ signal, setProgress }) => {
      if (!hasReviewText(doc)) throw new Error("AI_NO_TEXT");
      setProgress({ total: input.length, chars: 0 });
      const raw = await send(buildReviewPrompt(doc, definition, language), (_delta, full) => setProgress({ chars: full.length }), signal);
      signal.throwIfAborted();
      const review = parseReview(raw, definition);
      if (kind === "note") {
        for (const rating of Object.values(review.criteria)) {
          for (const item of rating.evidence) item.page = null;
        }
        for (const comment of review.comments) comment.page = null;
      }
      const entry: StoredReview = {
        id: crypto.randomUUID(), at: Date.now(), title: title.trim().slice(0, 500), rubric, review, answers: {},
        fingerprint: reviewFingerprint(text), truncated: text.length > input.length,
        checks: checkScoreSource(review, input, definition),
        pdfStructure: kind === "pdf" ? checkPdfStructure(text) : undefined,
      };
      try {
        await saveReview(ref, entry);
      } catch (cause) {
        throw new Error("REVIEW_STORAGE_FAILED", { cause });
      }
    },
  });
}

export const answerKey = (index: number, language: Language) => `${language}:${index}`;
export const answerTaskKey = (ref: string, id: string, key: string) => `${answerTaskPrefix(ref)}${id}:${key}`;

export function enqueueReviewAnswer(send: Send, doc: ReviewDoc, version: StoredReview, index: number, language: Language) {
  const { ref, kind, title, text } = doc;
  const question = version.review.questions[index];
  if (!question || doc.loading || reviewFingerprint(text) !== version.fingerprint) return;
  const key = answerKey(index, language);
  const snapshot = { ref, kind, title, text };
  return enqueueAiTask({
    kind: "review",
    title,
    noteId: kind === "note" ? ref : undefined,
    dedupeKey: answerTaskKey(ref, version.id, key),
    retain: false,
    run: async ({ signal, setProgress }) => {
      const raw = await send(buildAnswerPrompt(snapshot, question, language), (_delta, full) => setProgress({ chars: full.length }), signal);
      signal.throwIfAborted();
      const result = parseAnswer(raw);
      const quote = result.evidence;
      const source = normalizeReviewSource(text.slice(0, MAX_REVIEW_CHARS), kind);
      const citedText = kind === "pdf" && quote?.page != null ? source.pages.get(quote.page) : source.text;
      const verified = quote && citedText !== undefined && containsQuote(quote.quote, citedText);
      await saveReviewAnswer(ref, version.id, key, result.answer && verified
        ? { answer: result.answer, evidence: { ...quote, page: kind === "pdf" ? quote.page : null } }
        : { answer: "", evidence: null });
    },
  });
}
