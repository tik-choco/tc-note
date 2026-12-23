import { isRecord } from "../localStore";
import type { ScoreRubric } from "./score";
import type { Evidence, ReviewAnswer, ReviewComment, ReviewResult } from "./types";

/**
 * Tolerant extraction of the one JSON object a model was asked for. Models often wrap it in reasoning
 * (<think>…</think>), code fences or prose, leave trailing commas or raw newlines inside strings, or stop
 * mid-object when they hit the provider's output limit. Each of those is repaired here instead of failing.
 * Throws AI_INVALID_RESPONSE only when no object can be recovered at all.
 */
export function extractJson(raw: string, key: string): Record<string, unknown> {
  let text = raw.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '')
  // An unclosed reasoning block (output cut off inside it, or a template that drops the opening tag).
  text = text.replace(/^[\s\S]*?<\/(think|thinking|reasoning)>/i, '')
  const fenced = /```(?:json)?\s*([\s\S]*?)(?:```|$)/i.exec(text)
  if (fenced && fenced[1]!.includes('{')) text = fenced[1]!
  // A few candidates are enough: prose before the object rarely holds more than a brace or two.
  for (let start = text.indexOf('{'), tries = 0; start !== -1 && tries < 20; start = text.indexOf('{', start + 1), tries++) {
    const candidate = scanObject(text, start)
    const repaired = repair(candidate)
    // Curly quotes are only swapped as a last resort: inside Japanese prose they are legitimate text.
    for (const attempt of [candidate.text, repaired, repaired.replace(/[“”]/g, '"')]) {
      try {
        const value: unknown = JSON.parse(attempt)
        if (!isRecord(value)) continue
        const object = unwrap(value, key)
        if (Object.hasOwn(object, key)) return object
      } catch { /* try the next repair or the next '{' */ }
    }
  }
  throw new Error('AI_INVALID_RESPONSE')
}

/** TeX commands that start like a valid JSON escape (\frac reads as form feed + "rac"). */
const TEX_COMMANDS = new Set(('backslash bar beta big bigcap bigcup bigg bigl bigr binom bm bmod boldsymbol bot bullet '
  + 'fbox forall frac frown nabla ne neg neq nexists ngeq ni nleq nmid nolimits nonumber not notin nu '
  + 'rangle rbrace rbrack rceil rfloor rho right rightarrow rm rvert tan tanh tau tbinom text textbf textit textrm textsf '
  + 'textstyle texttt tfrac therefore theta tilde times to top triangle triangleq tt').split(' '))

/**
 * A single backslash in a JSON string that is really TeX the model forgot to escape: an invalid escape
 * (\alpha, \sum, \underline) or a known command. Doubled so the text survives JSON.parse unchanged.
 */
function isTexBackslash(text: string, i: number): boolean {
  const next = text[i + 1] ?? ''
  if (next === 'u') return !/^[0-9a-fA-F]{4}/.test(text.slice(i + 2, i + 6))
  if ('bfnrt'.includes(next) && next) return TEX_COMMANDS.has(/^[a-z]+/i.exec(text.slice(i + 1))![0])
  return !'"\\/'.includes(next) || !next
}

interface Scanned { text: string; open: string[]; inString: boolean }

/** Reads one balanced object from `start`, string-aware, so braces in prose after it are ignored. */
function scanObject(text: string, start: number): Scanned {
  const open: string[] = []
  let inString = false, escaped = false, out = ''
  for (let i = start; i < text.length; i++) {
    const c = text[i]!
    if (inString) {
      if (escaped) escaped = false
      else if (c === '\\') {
        if (isTexBackslash(text, i)) { out += '\\\\'; continue }
        escaped = true
      }
      else if (c === '"') inString = false
      // Raw control characters are invalid inside JSON strings but common in model output.
      else if (c === '\n') { out += '\\n'; continue }
      else if (c === '\r') continue
      else if (c === '\t') { out += '\\t'; continue }
      out += c
      continue
    }
    out += c
    if (c === '"') inString = true
    else if (c === '{' || c === '[') open.push(c === '{' ? '}' : ']')
    else if (c === '}' || c === ']') { open.pop(); if (!open.length) return { text: out, open, inString: false } }
  }
  return { text: out, open, inString }
}

/** Trailing commas and a cut-off tail: drop the incomplete last member and close what is still open. */
function repair({ text, open, inString }: Scanned): string {
  let s = inString ? text + '"' : text
  if (open.length) {
    // Cut back to the last complete value so a half-written key or number does not break the parse.
    s = s.replace(/,\s*"[^"]*"\s*:\s*"?[^"{}[\],]*$/, '').replace(/,\s*"[^"]*"?\s*$/, '').replace(/[,:]\s*$/, '')
    s += [...open].reverse().join('')
  }
  return s.replace(/,(\s*[}\]])/g, '$1')
}

/** `{"review": {…}}` or `{"result": {…}}` → the inner object, when the expected key is only found one level down. */
function unwrap(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  if (key in obj) return obj
  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && key in value) return value as Record<string, unknown>
  }
  return obj
}

const str = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const list = (value: unknown) => Array.isArray(value) ? value.slice(0, 20).map(item => str(item, 2_000)).filter(Boolean) : [];
const record = (value: unknown) => isRecord(value) ? value : {};
const numeric = (value: unknown) => typeof value === "number" ? value : typeof value === "string" ? parseFloat(value) : NaN;
const clamp = (value: number, max: number) => Math.min(max, Math.max(1, Math.round(value)));
const invalid = () => new Error("AI_INVALID_RESPONSE");

function page(value: unknown): number | null {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number > 0 ? number : null;
}

function evidence(value: unknown): Evidence | null {
  const item = record(value);
  const quote = str(item.quote, 600);
  return quote ? { quote, page: page(item.page) } : null;
}

export function validateReview(obj: Record<string, unknown>, rubric: ScoreRubric): ReviewResult {
  const rawCriteria = Array.isArray(obj.criteria)
    ? Object.fromEntries(obj.criteria.slice(0, 50).flatMap(item =>
        isRecord(item) && typeof item.id === "string" ? [[item.id, item]] : []))
    : record(obj.criteria);
  const criteria: ReviewResult["criteria"] = {};
  for (const { id } of rubric.criteria) {
    const entry = record(rawCriteria[id]);
    const score = numeric(entry.score);
    if (!Number.isFinite(score)) throw invalid();
    const confidence = numeric(entry.confidence);
    criteria[id] = {
      score: clamp(score, 5),
      confidence: Number.isFinite(confidence) ? clamp(confidence, 3) : 1,
      rationale: str(entry.rationale, 3_000),
      evidence: Array.isArray(entry.evidence) ? entry.evidence.slice(0, 5).map(evidence).filter(item => item !== null) : [],
    };
  }

  const comments: ReviewComment[] = Array.isArray(obj.comments) ? obj.comments.slice(0, 30).flatMap(item => {
    const entry = record(item);
    const comment = str(entry.comment, 2_000);
    const suggestion = str(entry.suggestion, 2_000);
    if (!comment || !suggestion || (entry.severity !== "major" && entry.severity !== "minor")) return [];
    return [{ page: page(entry.page), section: str(entry.section, 200), severity: entry.severity, comment, suggestion }];
  }) : [];

  return {
    criteria, comments,
    summary: str(obj.summary, 4_000),
    overall: str(obj.overall, 4_000),
    strengths: list(obj.strengths),
    weaknesses: list(obj.weaknesses),
    questions: list(obj.questions),
    fatalFlaws: list(obj.fatalFlaws),
    pathToAcceptance: list(obj.pathToAcceptance),
  };
}

export function parseReview(raw: string, rubric: ScoreRubric): ReviewResult {
  return validateReview(extractJson(raw, "criteria"), rubric);
}

export function validateAnswer(obj: Record<string, unknown>): ReviewAnswer {
  return { answer: str(obj.answer, 4_000), evidence: evidence(obj.evidence) };
}

export function parseAnswer(raw: string): ReviewAnswer {
  const obj = extractJson(raw, "answer");
  if (obj.answer !== null && typeof obj.answer !== "string") throw invalid();
  return validateAnswer(obj);
}
