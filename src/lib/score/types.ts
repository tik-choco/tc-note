export interface ReviewDoc {
  ref: string;
  kind: "note" | "pdf";
  title: string;
  text: string;
  loading?: boolean;
}

export interface Evidence {
  page: number | null;
  quote: string;
}

export interface CriterionRating {
  score: number;
  confidence: number;
  rationale: string;
  evidence: Evidence[];
}

export interface ReviewComment {
  page: number | null;
  section: string;
  severity: "major" | "minor";
  comment: string;
  suggestion: string;
}

export interface ReviewResult {
  summary: string;
  overall: string;
  strengths: string[];
  weaknesses: string[];
  questions: string[];
  fatalFlaws: string[];
  comments: ReviewComment[];
  pathToAcceptance: string[];
  criteria: Record<string, CriterionRating>;
}

export interface ReviewAnswer {
  answer: string;
  evidence: Evidence | null;
}
