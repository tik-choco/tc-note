import { ARTICLE_RUBRIC, DOCS_RUBRIC, GENERAL_RUBRIC, type Rubric } from "../reviewRubric";
import { normalizeForMatch, verifyQuote } from "./evidence";
import { scoringStructure, STRUCTURE_IDS } from "./structure";
import type { ReviewResult } from "./types";

export const SCORER_VERSION = 2;

export interface Criterion {
  id: string;
  weight: number;
  anchors: string;
}

const criterion = (id: string, weight: number, question: string, levels: [string, string, string]): Criterion =>
  ({ id, weight, anchors: `${question} 1 = ${levels[0]}, 3 = ${levels[1]}, 5 = ${levels[2]}.` });

export const CRITERIA: Criterion[] = [
  criterion("soundness", 0.25, "Are methods, derivations and claims technically correct and justified?", ["major errors or unsupported central claims", "mostly correct with notable gaps", "rigorous with no identifiable errors"]),
  criterion("evidence", 0.2, "Do experiments/data/proofs actually support the claims (baselines, ablations, statistics, sample size)?", ["no or anecdotal evidence", "supports main claim with missing controls", "strong, well-controlled, statistically sound"]),
  criterion("novelty", 0.2, "How new is the contribution relative to cited prior work?", ["known or incremental re-packaging", "meaningful but expected extension", "clearly new idea or result"]),
  criterion("significance", 0.15, "Impact if the claims hold.", ["negligible", "useful to a sub-community", "likely to change practice or open a direction"]),
  criterion("clarity", 0.1, "Organization, precision of writing, figures, definitions.", ["hard to follow", "understandable with effort", "clear and precise"]),
  criterion("reproducibility", 0.1, "Could an expert reproduce the work (details, hyperparameters, code/data availability)?", ["key details missing", "partially", "fully specified with artifacts"]),
];

export const BASE_SHARE = 0.9;
export const CAP_UNSOUND = 40;
export const CAP_FATAL = 45;

export interface ScoreRubric {
  criteria: Criterion[];
  role: string;
  soundnessId: string;
  baseShare: number;
}

const writingRubric = (rubric: Rubric, soundnessId: string): ScoreRubric => ({
  criteria: rubric.criteria.map(({ id, definition }, index) =>
    criterion(id, [0.25, 0.2, 0.2, 0.15, 0.2][index], definition, [
      "major problems undermine this aspect", "adequate with notable gaps", "consistently strong and effective",
    ])),
  role: rubric.reviewerRole,
  soundnessId,
  baseShare: 1,
});

export const SCORE_RUBRICS = {
  general: writingRubric(GENERAL_RUBRIC, "coherence"),
  research: { criteria: CRITERIA, role: "You are a supportive senior peer reviewer.", soundnessId: "soundness", baseShare: BASE_SHARE },
  article: writingRubric(ARTICLE_RUBRIC, "accuracySupport"),
  docs: writingRubric(DOCS_RUBRIC, "accuracy"),
} satisfies Record<string, ScoreRubric>;

export type RubricId = keyof typeof SCORE_RUBRICS;

export const DECISION_BANDS = [
  { decision: "Strong Accept", min: 80 },
  { decision: "Accept", min: 65 },
  { decision: "Borderline", min: 50 },
  { decision: "Weak Reject", min: 35 },
  { decision: "Reject", min: 0 },
] as const;

export type Decision = typeof DECISION_BANDS[number]["decision"];

export function decide(total: number): Decision {
  return DECISION_BANDS.find(band => total >= band.min)?.decision ?? "Reject";
}

export interface CriterionScore {
  id: string;
  weight: number;
  raw: number;
  adjusted: number;
  verified: number;
  quotes: number;
  checks: boolean[];
  points: number;
}

export interface ScoreBreakdown {
  version: number;
  total: number;
  base: number;
  decision: Decision;
  criteria: CriterionScore[];
  structure: { id: typeof STRUCTURE_IDS[number]; present: boolean }[];
  completeness: number;
  structurePoints: number;
  uncapped: number;
  caps: ("unsound" | "fatal")[];
  confidence: number;
  confidenceFactors: { self: number; verifiedRatio: number; truncated: boolean; mostlyOcr: boolean };
}

export interface SourceChecks {
  evidence: boolean[][];
  structure: boolean[];
}

export function checkScoreSource(review: ReviewResult, text: string, rubric: ScoreRubric): SourceChecks {
  const source = normalizeForMatch(text);
  return {
    evidence: rubric.criteria.map(({ id }) =>
      (review.criteria[id]?.evidence ?? []).map(item => verifyQuote(item.quote, source))),
    structure: rubric.baseShare < 1 ? scoringStructure(text) : [],
  };
}

interface ScanInfo {
  truncated?: boolean;
  scannedPages?: number;
  ocrPages?: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function scoreReview(
  review: ReviewResult,
  source: string | SourceChecks,
  rubric: ScoreRubric = SCORE_RUBRICS.research,
  scan?: ScanInfo,
): ScoreBreakdown {
  const { baseShare, soundnessId } = rubric;
  const sourceChecks = typeof source === "string" ? checkScoreSource(review, source, rubric) : source;
  const criteria = rubric.criteria.map(({ id, weight }, index) => {
    const rating = review.criteria[id];
    const raw = clamp(rating?.score || 3, 1, 5);
    const evidence = rating?.evidence || [];
    const checks = sourceChecks.evidence[index];
    const verified = checks.filter(Boolean).length;
    const ratio = evidence.length ? verified / evidence.length : 0;
    const adjusted = 3 + (raw - 3) * (0.5 + 0.5 * ratio);
    return { id, weight, raw, adjusted, verified, quotes: evidence.length, checks, points: baseShare * weight * (adjusted - 1) / 4 * 100 };
  });
  const base = criteria.reduce((sum, c) => sum + c.weight * (c.adjusted - 1) / 4 * 100, 0);
  const structure = sourceChecks.structure.map((present, index) => ({ id: STRUCTURE_IDS[index], present }));
  const completeness = structure.length ? structure.filter(s => s.present).length / structure.length : 0;
  const structurePoints = (1 - baseShare) * completeness * 100;
  const uncapped = baseShare * base + structurePoints;
  let total = uncapped;
  const caps: ScoreBreakdown["caps"] = [];
  const unsound = criteria.find(c => c.id === soundnessId)!.adjusted < 2;
  const fatal = review.fatalFlaws.length > 0;
  if (unsound) { caps.push("unsound"); total = Math.min(total, CAP_UNSOUND); }
  if (fatal) { caps.push("fatal"); total = Math.min(total, CAP_FATAL); }
  total = Math.round(clamp(total, 0, 100));

  const quotes = criteria.reduce((sum, c) => sum + c.quotes, 0);
  const verifiedRatio = quotes ? criteria.reduce((sum, c) => sum + c.verified, 0) / quotes : 0;
  const selfConfidence = rubric.criteria.reduce((sum, { id }) =>
    sum + clamp(review.criteria[id]?.confidence || 1, 1, 3), 0) / rubric.criteria.length / 3;
  let confidence = selfConfidence * (0.5 + 0.5 * verifiedRatio);
  const truncated = Boolean(scan?.truncated);
  const mostlyOcr = Boolean(scan && scan.scannedPages && (scan.ocrPages ?? 0) / scan.scannedPages > 0.5);
  if (truncated) confidence *= 0.85;
  if (mostlyOcr) confidence *= 0.9;

  return {
    version: SCORER_VERSION, total, base: Math.round(base), decision: decide(total), criteria, structure, completeness,
    structurePoints, uncapped, caps, confidence: Math.round(confidence * 100) / 100,
    confidenceFactors: { self: selfConfidence, verifiedRatio, truncated, mostlyOcr },
  };
}
