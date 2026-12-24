import { useMemo } from "preact/hooks";
import { cancelAiTask, getAiTasks } from "../aiTaskQueue";
import { isRecord } from "../localStore";
import { createMistStore } from "../mistStore";
import { validateAnswer, validateReview } from "./parse";
import { BASE_SHARE, SCORE_RUBRICS, scoreReview, type RubricId, type SourceChecks } from "./score";
import { STRUCTURE_IDS } from "./structure";
import type { ReviewAnswer, ReviewResult } from "./types";

export interface StoredReview {
  id: string;
  at: number;
  title: string;
  rubric: RubricId;
  fingerprint: string;
  truncated: boolean;
  review: ReviewResult;
  checks: SourceChecks;
  pdfStructure?: boolean[];
  answers: Record<string, ReviewAnswer>;
}

type ReviewHistory = Record<string, StoredReview[]>;

const MAX_VERSIONS_PER_REF = 5;
const MAX_VERSIONS = 80;
const MAX_STORE_CHARS = 1_000_000;

function isBooleanList(value: unknown, length: number): value is boolean[] {
  return Array.isArray(value) && value.length === length && value.every(item => typeof item === "boolean");
}

function readVersion(raw: unknown): StoredReview | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.title !== "string" ||
      typeof raw.at !== "number" || !Number.isFinite(raw.at) || typeof raw.fingerprint !== "string" ||
      typeof raw.rubric !== "string" || !Object.hasOwn(SCORE_RUBRICS, raw.rubric) ||
      !isRecord(raw.review) || !isRecord(raw.checks)) return null;

  const rubric = raw.rubric as RubricId;
  const definition = SCORE_RUBRICS[rubric];
  let review: ReviewResult;
  try {
    review = validateReview(raw.review, definition);
  } catch {
    return null;
  }
  const { evidence, structure } = raw.checks;
  if (!Array.isArray(evidence) || evidence.length !== definition.criteria.length ||
      !definition.criteria.every(({ id }, i) => isBooleanList(evidence[i], review.criteria[id].evidence.length)) ||
      !isBooleanList(structure, definition.baseShare === BASE_SHARE ? STRUCTURE_IDS.length : 0)) return null;
  const answers = Object.fromEntries(isRecord(raw.answers) ? Object.entries(raw.answers).flatMap(([key, answer]) =>
    isRecord(answer) ? [[key, validateAnswer(answer)]] : []) : []);

  return {
    id: raw.id, at: raw.at, title: raw.title, rubric, fingerprint: raw.fingerprint, review, answers,
    truncated: raw.truncated === true, checks: { evidence, structure },
    pdfStructure: isBooleanList(raw.pdfStructure, STRUCTURE_IDS.length) ? raw.pdfStructure : undefined,
  };
}

function parseHistory(raw: unknown): ReviewHistory {
  const entries: [string, StoredReview[]][] = [];
  if (isRecord(raw)) {
    for (const [ref, value] of Object.entries(raw)) {
      if (!Array.isArray(value)) continue;
      const versions = value.slice(0, MAX_VERSIONS_PER_REF).map(readVersion).filter(item => item !== null);
      if (versions.length) entries.push([ref, versions]);
    }
  }
  return Object.fromEntries(entries);
}

function mergeHistory(stored: ReviewHistory, legacy: ReviewHistory): ReviewHistory {
  const next = { ...stored };
  for (const [ref, old] of Object.entries(legacy)) {
    const versions = new Map(old.map(entry => [entry.id, entry]));
    for (const entry of versionsOf(stored, ref)) {
      versions.set(entry.id, { ...entry, answers: { ...versions.get(entry.id)?.answers, ...entry.answers } });
    }
    next[ref] = [...versions.values()].sort((a, b) => b.at - a.at).slice(0, MAX_VERSIONS_PER_REF);
  }
  return trimHistory(next);
}

const versionsOf = (history: ReviewHistory, ref: string) => Object.hasOwn(history, ref) ? history[ref] : [];

export const reviewStore = createMistStore<ReviewHistory>("tc-note:score-reviews", parseHistory, mergeHistory);

export function storedReviewScore(entry: StoredReview) {
  return scoreReview(entry.review, entry.checks, SCORE_RUBRICS[entry.rubric], { truncated: entry.truncated });
}

export function useReviewScores(): Record<string, { total: number; at: number }> {
  const history = reviewStore.use();
  return useMemo(() => Object.fromEntries(Object.entries(history).map(([ref, [latest]]) =>
    [ref, { total: storedReviewScore(latest).total, at: latest.at }])), [history]);
}

/** Drops the oldest versions, past ones first, until `next` fits the limits. */
function trimHistory(next: ReviewHistory, protectedId?: string): ReviewHistory {
  const candidates = Object.entries(next).flatMap(([ref, versions]) =>
    versions.flatMap(({ id, at }, index) => id === protectedId ? [] : [{ ref, id, at, latest: index === 0 }]));
  candidates.sort((a, b) => Number(a.latest) - Number(b.latest) || a.at - b.at);
  let count = Object.values(next).reduce((sum, versions) => sum + versions.length, 0);

  for (const candidate of candidates) {
    if (count <= MAX_VERSIONS && JSON.stringify(next).length <= MAX_STORE_CHARS) return next;
    const versions = next[candidate.ref].filter(({ id }) => id !== candidate.id);
    if (versions.length) next[candidate.ref] = versions;
    else delete next[candidate.ref];
    count--;
  }
  if (JSON.stringify(next).length > MAX_STORE_CHARS) throw new Error("REVIEW_STORAGE_FULL");
  return next;
}

export function saveReview(ref: string, entry: StoredReview): Promise<void> {
  return reviewStore.update(history =>
    trimHistory({ ...history, [ref]: [entry, ...versionsOf(history, ref)].slice(0, MAX_VERSIONS_PER_REF) }, entry.id));
}

export function saveReviewAnswer(ref: string, id: string, key: string, answer: ReviewAnswer): Promise<void> {
  return reviewStore.update(history => {
    const versions = versionsOf(history, ref);
    if (!versions.some(entry => entry.id === id)) return history;
    return trimHistory({ ...history, [ref]: versions.map(entry => entry.id === id
      ? { ...entry, answers: { ...entry.answers, [key]: answer } }
      : entry) }, id);
  });
}

export const reviewTaskKey = (ref: string) => `score-review:${ref}`;
export const answerTaskPrefix = (ref: string) => `score-answer:${JSON.stringify(ref)}:`;

export function deleteReviews(ref: string): Promise<void> {
  // Cancel first, so that a review finishing meanwhile cannot be saved after the deletion.
  for (const task of getAiTasks()) {
    if (task.dedupeKey === reviewTaskKey(ref) || task.dedupeKey?.startsWith(answerTaskPrefix(ref))) cancelAiTask(task.id);
  }
  return reviewStore.update(history => {
    if (!Object.hasOwn(history, ref)) return history;
    const next = { ...history };
    delete next[ref];
    return next;
  });
}
