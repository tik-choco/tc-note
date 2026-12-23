import { useId, useMemo, useState } from "preact/hooks";
import { useT } from "../../hooks/useAppSettings";
import type { UseLlmNetResult } from "../../hooks/useLlmNet";
import { cancelAiTask, type AiTask } from "../../lib/aiTaskQueue";
import type { Language } from "../../lib/appSettings";
import { containsQuote, normalizeReviewSource } from "../../lib/score/evidence";
import { MAX_REVIEW_CHARS } from "../../lib/score/prompt";
import { answerKey, answerTaskKey, enqueueReviewAnswer } from "../../lib/score/runReview";
import { CAP_FATAL, CAP_UNSOUND, SCORE_RUBRICS, type ScoreBreakdown } from "../../lib/score/score";
import type { StoredReview } from "../../lib/score/store";
import { STRUCTURE_IDS } from "../../lib/score/structure";
import type { Evidence, ReviewDoc } from "../../lib/score/types";
import { Icon } from "../Icon";

type Translate = ReturnType<typeof useT>;
const TABS = ["criteria", "strengthsWeaknesses", "comments", "questions"] as const;
const CRITERION_LABELS = {
  soundness: "score.criterion.soundness", evidence: "score.criterion.evidence", novelty: "score.criterion.novelty",
  significance: "score.criterion.significance", clarity: "score.criterion.clarity", reproducibility: "score.criterion.reproducibility",
  structure: "score.criterion.structure", coherence: "score.criterion.coherence", tone: "score.criterion.tone",
  polish: "score.criterion.polish", hookEngagement: "score.criterion.hookEngagement", accuracySupport: "score.criterion.accuracySupport",
  style: "score.criterion.style", accuracy: "score.criterion.accuracy", completeness: "score.criterion.completeness",
  examples: "score.criterion.examples",
} as const;

function criterionLabel(id: string, t: Translate): string {
  return t(CRITERION_LABELS[id as keyof typeof CRITERION_LABELS]);
}

export function taskPending(task: AiTask | undefined): task is AiTask & { status: "queued" | "running" | "cancelling" } {
  return task?.status === "queued" || task?.status === "running" || task?.status === "cancelling";
}

interface ReviewDetailsProps {
  doc: ReviewDoc;
  net: UseLlmNetResult;
  language: Language;
  entry: StoredReview;
  score: ScoreBreakdown;
  tasks: readonly AiTask[];
  sourceMatches: boolean;
  onLocateQuote(quote: string, page: number | null): boolean;
}

export function ReviewDetails({ doc, net, language, entry, score, tasks, sourceMatches, onLocateQuote }: ReviewDetailsProps) {
  const t = useT();
  const prefix = useId();
  const [tab, setTab] = useState<typeof TABS[number]>("criteria");
  const { review } = entry;
  const source = useMemo(() => normalizeReviewSource(doc.text, doc.kind), [doc.text, doc.kind]);

  return <>
    {(review.overall || review.summary) && <p class="score-review-summary">{review.overall || review.summary}</p>}
    <div class="score-review-pills score-review-tabs" role="tablist" aria-label={t("score.review")}>
      {TABS.map((name, index) => {
        const count = name === "comments" ? review.comments.length : name === "questions" ? review.questions.length : undefined;
        return <button type="button" role="tab" id={`${prefix}-${name}`} aria-controls={`${prefix}-panel`}
          key={name} aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} onClick={() => setTab(name)}
          onKeyDown={event => {
            const next = event.key === "ArrowLeft" ? (index + TABS.length - 1) % TABS.length :
              event.key === "ArrowRight" ? (index + 1) % TABS.length : event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : -1;
            if (next < 0) return;
            event.preventDefault();
            setTab(TABS[next]);
            document.getElementById(`${prefix}-${TABS[next]}`)?.focus();
          }}>
          {t(`score.${name}`)}{count !== undefined && ` ${count}`}
        </button>;
      })}
    </div>
    <div role="tabpanel" id={`${prefix}-panel`} tabIndex={0} aria-labelledby={`${prefix}-${tab}`} class="score-review-panel">
      {tab === "criteria" && <>
        {score.criteria.map(criterion => {
          const rating = review.criteria[criterion.id];
          return <details class="score-review-criterion" key={criterion.id}>
            <summary>
              <span>{criterionLabel(criterion.id, t)}</span>
              <span class="score-review-criterion-track" aria-hidden="true"><span style={{ width: `${(criterion.adjusted - 1) / 4 * 100}%` }} /></span>
              <span class="score-review-rating">{criterion.adjusted.toLocaleString(language, { maximumFractionDigits: 1 })}</span>
            </summary>
            <div class="score-review-rationale">
              {rating.rationale && <p>{rating.rationale}</p>}
              {rating.evidence.map((item, index) => <Quote key={index} item={item} source={source} loading={doc.loading} locate={onLocateQuote} />)}
            </div>
          </details>;
        })}
        {entry.pdfStructure && <ul class="score-review-structure" aria-label={t("score.structure")}>
          {entry.pdfStructure.map((present, index) => {
            const id = STRUCTURE_IDS[index];
            const name = t(`score.structure.${id}`);
            return <li key={id} data-present={present} aria-label={t(present ? "score.present" : "score.absent", { name })}>
              <Icon name={present ? "check" : "close"} size={13} />{name}
            </li>;
          })}
        </ul>}
      </>}
      {tab === "strengthsWeaknesses" && <>
        <List title={t("score.strengths")} items={review.strengths} />
        <List title={t("score.weaknesses")} items={review.weaknesses} />
        <List title={t("score.fatalFlaws")} items={review.fatalFlaws} />
        <List title={t("score.path")} items={review.pathToAcceptance} ordered />
      </>}
      {tab === "comments" && <ul class="score-review-items">
        {review.comments.map((comment, index) => <li key={index}>
          <div class="score-review-comment-meta">
            <span class="score-review-severity" data-severity={comment.severity}>{t(`score.${comment.severity}`)}</span>
            {comment.page && <span>{t("score.page", { page: comment.page })}</span>}
            {comment.section && <span>{comment.section}</span>}
          </div>
          <p>{comment.comment}</p>
          <p><strong>{t("score.suggestion")}</strong> {comment.suggestion}</p>
        </li>)}
      </ul>}
      {tab === "questions" && <ul class="score-review-items">
        {review.questions.map((question, index) => {
          const key = answerKey(index, language);
          const task = tasks.findLast(item => item.dedupeKey === answerTaskKey(doc.ref, entry.id, key));
          const pending = taskPending(task);
          const answer = entry.answers[key];
          return <li key={index}>
            <button type="button" class="score-review-question" disabled={!sourceMatches || pending || !!answer}
              title={!sourceMatches ? t("score.changed") : undefined}
              onClick={() => enqueueReviewAnswer(net.send, doc, entry, index, language)}>{question}</button>
            {pending && <div class="score-review-progress">
              <span role="status">{task.status === "queued" ? t("score.queued") : task.status === "cancelling" ? t("score.cancelling") :
                t("score.received", { count: (task.progress.chars ?? 0).toLocaleString(language) })}</span>
              <button type="button" class="score-review-button" disabled={task.status === "cancelling"}
                onClick={() => cancelAiTask(task.id)}>{t("score.cancel")}</button>
            </div>}
            {task?.status === "failed" && <div class="score-review-progress">
              <span role="alert">{t("score.answerFailed")}</span>
              <button type="button" class="score-review-button" disabled={!sourceMatches} onClick={() =>
                enqueueReviewAnswer(net.send, doc, entry, index, language)}>{t("score.retry")}</button>
            </div>}
            {answer && <div role="status" class="score-review-answer">
              <p>{answer.answer || t("score.noAnswer")}</p>
              {answer.evidence && <Quote item={answer.evidence} source={source} loading={doc.loading} locate={onLocateQuote} />}
            </div>}
          </li>;
        })}
      </ul>}
    </div>
    <details class="score-review-method">
      <summary><Icon name="rubric" size={14} />{t("score.method")}</summary>
      <Method entry={entry} score={score} t={t} language={language} />
    </details>
  </>;
}

type NormalizedSource = ReturnType<typeof normalizeReviewSource>;

function Quote({ item, source, loading, locate }: {
  item: Evidence;
  source: NormalizedSource;
  loading?: boolean;
  locate: ReviewDetailsProps["onLocateQuote"];
}) {
  const t = useT();
  const [missed, setMissed] = useState(false);
  const cited = item.page === null ? undefined : source.pages.get(item.page);
  const page = cited !== undefined && containsQuote(item.quote, cited) ? item.page :
    [...source.pages].find(([, text]) => containsQuote(item.quote, text))?.[0] ?? null;
  const verified = page !== null || containsQuote(item.quote, source.text);
  const pageLabel = page ?? item.page;
  const content = <><Icon name={verified ? "check" : "close"} size={13} /><q>{item.quote}</q>
    {pageLabel !== null && <span>{t("score.page", { page: pageLabel })}</span>}</>;

  return <div class="score-review-citation">
    {verified && !loading
      ? <button type="button" title={t("score.locate")} onClick={() => setMissed(!locate(item.quote, page))}>{content}</button>
      : <span data-missing={!loading} title={!loading ? t("score.quoteMissing") : undefined}>{content}</span>}
    {missed && verified && <span role="status">{t("score.locateFailed")}</span>}
  </div>;
}

function List({ title, items, ordered }: { title: string; items: string[]; ordered?: boolean }) {
  if (!items.length) return null;
  const Tag = ordered ? "ol" : "ul";
  return <div class="score-review-list">
    <h3>{title}</h3>
    <Tag>{items.map((item, index) => <li key={index}>{item}</li>)}</Tag>
  </div>;
}

function capText(entry: StoredReview, score: ScoreBreakdown, t: Translate): string[] {
  const soundness = criterionLabel(SCORE_RUBRICS[entry.rubric].soundnessId, t);
  return score.caps.map(cap => cap === "unsound" ? t("score.capUnsound", { name: soundness, score: CAP_UNSOUND })
    : t("score.capFatal", { score: CAP_FATAL }));
}

function Method({ entry, score, t, language }: { entry: StoredReview; score: ScoreBreakdown; t: Translate; language: Language }) {
  const format = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const baseShare = SCORE_RUBRICS[entry.rubric].baseShare;
  const caps = capText(entry, score, t);
  return <div class="score-review-method-body">
    <p>{t("score.evidenceFactor")}</p>
    <table>
      <thead><tr><th scope="col">{t("score.criterion")}</th><th scope="col">{t("score.weight")}</th><th scope="col">{t("score.points")}</th></tr></thead>
      <tbody>
        {score.criteria.map(criterion => <tr key={criterion.id}>
          <th scope="row">{criterionLabel(criterion.id, t)}</th>
          <td>{format.format(criterion.weight * baseShare * 100)}%</td><td>{format.format(criterion.points)}</td>
        </tr>)}
        {score.structure.length > 0 && <tr>
          <th scope="row">{t("score.scoringStructure")}</th><td>{format.format((1 - baseShare) * 100)}%</td>
          <td>{format.format(score.structurePoints)}</td>
        </tr>}
      </tbody>
      <tfoot><tr><th scope="row" colSpan={2}>{t("score.uncapped")}</th><td>{format.format(score.uncapped)}</td></tr></tfoot>
    </table>
    {caps.length ? <ul>{caps.map(cap => <li key={cap}>{cap}</li>)}</ul> : <p>{t("score.noCap")}</p>}
    {score.confidenceFactors.truncated && <p>{t("score.truncated", { count: MAX_REVIEW_CHARS.toLocaleString(language) })}</p>}
  </div>;
}

function plainMarkdown(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/[\\`*_{}\[\]#|~]/g, "\\$&").replace(/\r?\n/g, " ").replace(/^(\d+)\.(?=\s)/, "$1\\.");
}

export function reviewMarkdown(entry: StoredReview, score: ScoreBreakdown, language: Language, t: Translate): string {
  const { review } = entry;
  const fmt = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const list = (title: string, items: string[], ordered = false) => items.length
    ? [`## ${title}`, ...items.map((item, index) => `${ordered ? `${index + 1}.` : "-"} ${plainMarkdown(item)}`), ""] : [];

  return [
    `**${score.total}/100 · ${score.decision}** · ${t("score.confidence", { score: Math.round(score.confidence * 100) })}`,
    t("score.scoredRubric", { name: t(`score.rubric.${entry.rubric}`) }), "",
    ...[review.summary, review.overall].filter(Boolean).flatMap(text => [plainMarkdown(text), ""]),
    ...list(t("score.fatalFlaws"), review.fatalFlaws),
    `## ${t("score.criteria")}`, "",
    ...score.criteria.flatMap(({ id, adjusted }) => [
      `### ${criterionLabel(id, t)} · ${fmt.format(adjusted)}/5`, "",
      plainMarkdown(review.criteria[id].rationale), "",
      ...review.criteria[id].evidence.map(({ quote, page }) => `> ${plainMarkdown(quote)}${page ? ` · ${t("score.page", { page })}` : ""}`), "",
    ]),
    ...list(t("score.strengths"), review.strengths),
    ...list(t("score.weaknesses"), review.weaknesses),
    ...list(t("score.path"), review.pathToAcceptance, true),
    ...list(t("score.comments"), review.comments.map(item => [
      t(`score.${item.severity}`), item.page && t("score.page", { page: item.page }), item.section, item.comment, item.suggestion,
    ].filter(Boolean).join(" · "))),
    ...list(t("score.questions"), review.questions.map((question, index) => {
      const answer = entry.answers[answerKey(index, language)];
      return answer ? `${question} — ${answer.answer || t("score.noAnswer")}` : question;
    })),
    ...list(t("score.method"), capText(entry, score, t)),
  ].join("\n");
}
