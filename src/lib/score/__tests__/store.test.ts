import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetAiTaskQueueForTests, cancelAiTask, getAiTasks } from "../../aiTaskQueue";
import { enqueueReview, enqueueReviewAnswer, reviewFingerprint } from "../runReview";
import { checkScoreSource, SCORE_RUBRICS } from "../score";
import { deleteReviews, reviewStore, saveReview, storedReviewScore, type StoredReview } from "../store";
import { parseReview } from "../parse";

const answers = JSON.stringify({
  criteria: Object.fromEntries(SCORE_RUBRICS.general.criteria.map(({ id }) => [id, { score: 4, confidence: 3 }])),
  questions: ["What result is given?"],
});
const text = "The measured result is 12 milliseconds.";
const review = parseReview(answers, SCORE_RUBRICS.general);

function version(id: string, at: number): StoredReview {
  return {
    id, at, title: "Draft", rubric: "general", fingerprint: reviewFingerprint(text), truncated: false, review,
    checks: checkScoreSource(review, text, SCORE_RUBRICS.general), answers: {},
  };
}

let storage: Map<string, string>;
let quota: number;
const key = "tc-note:score-reviews";
beforeEach(() => {
  storage = new Map();
  quota = Infinity;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (value.length > quota) throw new DOMException("Space exhausted", "QuotaExceededError");
      storage.set(key, value);
    },
  });
  vi.useFakeTimers();
});
afterEach(() => {
  __resetAiTaskQueueForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("review history", () => {
  it("keeps at most five versions per document and limits total retention", () => {
    for (let n = 1; n <= 6; n++) saveReview("note", version(`a${n}`, n));
    expect(reviewStore.get().note.map(item => item.at)).toEqual([6, 5, 4, 3, 2]);
    for (let n = 1; n <= 79; n++) saveReview(`file:${n}`, version(`file-version-${n}`, 100 + n));
    const history = reviewStore.get();
    expect(Object.keys(history)).toHaveLength(80);
    expect(history.note.map(item => item.at)).toEqual([6]);
    deleteReviews("note");
    expect(reviewStore.get().note).toBeUndefined();
    expect(reviewStore.get()["file:1"]).toHaveLength(1);
  });

  it("drops the oldest past version first after a quota failure", () => {
    for (const [ref, id, at] of [["older", "a", 1], ["newer", "b", 2], ["older", "c", 3], ["newer", "d", 4]] as const) {
      saveReview(ref, version(id, at));
    }
    quota = storage.get(key)!.length + 5;
    saveReview("newer", version("e", 5));
    expect(reviewStore.get().older.map(item => item.id)).toEqual(["c"]);
    expect(reviewStore.get().newer.map(item => item.id)).toEqual(["e", "d", "b"]);
  });

  it("restores checked scoring data after a storage read", () => {
    saveReview("note", version("a", 1));
    storage.set(key, storage.get(key)! + " ");
    expect(storedReviewScore(reviewStore.get().note[0]).total).toBe(63);
  });
});

describe("queued reviews and questions", () => {
  const doc = { ref: "note-a", kind: "note" as const, title: "Draft", text };

  it("deduplicates by ref and saves each review against its original input", async () => {
    const send = vi.fn(async () => answers);
    const first = enqueueReview(send, doc, "general", "ja");
    expect(enqueueReview(send, { ...doc, text: "edited" }, "general", "en").id).toBe(first.id);
    const second = enqueueReview(send, { ...doc, ref: "note-b", text: "different" }, "general", "en");
    expect(second.id).not.toBe(first.id);
    expect(second.noteId).toBe("note-b");
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(2);
    expect(reviewStore.get()["note-a"][0].fingerprint).toBe(reviewFingerprint(text));
    expect(reviewStore.get()["note-b"][0].fingerprint).toBe(reviewFingerprint("different"));
  });

  it("checks cancellation after an in-flight response", async () => {
    let respond: ((text: string) => void) | undefined;
    const task = enqueueReview(() => new Promise(resolve => { respond = resolve; }), doc, "general", "ja");
    await vi.advanceTimersByTimeAsync(0);
    expect(getAiTasks().find(({ id }) => id === task.id)?.status).toBe("running");
    cancelAiTask(task.id);
    respond?.(answers);
    await vi.runAllTimersAsync();
    expect(reviewStore.get()["note-a"]).toBeUndefined();
  });

  it("uses research scoring for PDF input and retains the PDF checklist", async () => {
    const paper = { ref: "file:paper", kind: "pdf" as const, title: "Paper", text: "[Page 1]\nAbstract\nMethods\n" + text };
    const response = JSON.stringify({
      criteria: Object.fromEntries(SCORE_RUBRICS.research.criteria.map(({ id }) => [id, {
        score: 4, confidence: 3, evidence: [{ quote: text, page: 1 }],
      }])),
    });
    const task = enqueueReview(async () => response, paper, "article", "en");
    expect(task.noteId).toBeUndefined();
    await vi.runAllTimersAsync();
    const stored = reviewStore.get()[paper.ref][0];
    expect(stored.rubric).toBe("research");
    expect(stored.pdfStructure).toEqual([true, true, false, false, false, false]);
    expect(storedReviewScore(stored).total).toBe(71);
  });

  it("binds an answer to its review version and rejects unsupported answers", async () => {
    const first = version("first", 1);
    saveReview(doc.ref, first);
    const send = vi.fn(async () => JSON.stringify({ answer: "13 milliseconds", evidence: { quote: "A made-up result", page: null } }));
    expect(enqueueReviewAnswer(send, { ...doc, text: "changed" }, first, 0, "ja")).toBeUndefined();
    enqueueReviewAnswer(send, doc, first, 0, "ja");
    saveReview(doc.ref, version("second", 2));
    await vi.runAllTimersAsync();
    expect(reviewStore.get()[doc.ref][0].answers).toEqual({});
    expect(reviewStore.get()[doc.ref][1].answers["ja:0"]).toEqual({ answer: "", evidence: null });
    enqueueReviewAnswer(async () => JSON.stringify({ answer: "12 ms", evidence: { quote: text, page: null } }), doc, first, 0, "en");
    await vi.runAllTimersAsync();
    expect(reviewStore.get()[doc.ref][1].answers["en:0"]).toEqual({ answer: "12 ms", evidence: { quote: text, page: null } });
  });
});
