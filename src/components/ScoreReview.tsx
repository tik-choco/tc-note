import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { useAiTaskQueue } from "../hooks/useAiTaskQueue";
import { useT } from "../hooks/useAppSettings";
import type { UseLlmNetResult } from "../hooks/useLlmNet";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss";
import { cancelAiTask } from "../lib/aiTaskQueue";
import type { Language } from "../lib/appSettings";
import { splitBlocks } from "../lib/blocks";
import { findDuplicateSentences } from "../lib/duplicateDetection";
import { enqueueReview, hasReviewText, reviewFingerprint } from "../lib/score/runReview";
import { DECISION_BANDS, SCORE_RUBRICS, type RubricId } from "../lib/score/score";
import { reviewStore, reviewTaskKey, storedReviewScore } from "../lib/score/store";
import type { ReviewDoc } from "../lib/score/types";
import { Icon } from "./Icon";
import { ReviewDetails, reviewMarkdown, taskPending } from "./scoreReview/ReviewDetails";
import "../styles/score-review.css";

export type { ReviewDoc } from "../lib/score/types";

export interface ScoreReviewProps {
  net: UseLlmNetResult;
  doc: ReviewDoc | null;
  language: Language;
  onLocateQuote(quote: string, page: number | null): boolean;
  onSaveToNote(title: string, markdown: string): void;
}

export function ScoreReview(props: ScoreReviewProps) {
  return props.doc
    ? <ScoreReviewDocument key={props.doc.ref} {...props} doc={props.doc} />
    : <div class="score-review" />;
}

function ScoreReviewDocument({ net, doc, language, onLocateQuote, onSaveToNote }: ScoreReviewProps & { doc: ReviewDoc }) {
  const t = useT();
  const history = reviewStore.use();
  const loading = reviewStore.useLoading();
  const versions = Object.hasOwn(history, doc.ref) ? history[doc.ref] : [];
  const latest = versions[0];
  const [selected, setSelected] = useState<string | null>(null);
  const [pickedRubric, setPickedRubric] = useState<RubricId | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const historyControls = useRef<HTMLDivElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  usePopoverDismiss(historyControls, showHistory, () => {
    if (historyControls.current?.contains(document.activeElement)) historyButton.current?.focus();
    setShowHistory(false);
  });

  const entry = versions.find(version => version.id === selected) ?? latest;
  const past = entry !== latest;
  const rubric = pickedRubric ?? latest?.rubric ?? "general";
  const score = useMemo(() => entry && storedReviewScore(entry), [entry]);
  const prior = entry && versions[versions.indexOf(entry) + 1];
  const delta = score && prior ? score.total - storedReviewScore(prior).total : undefined;
  const hasReview = Boolean(latest);
  const fingerprint = useMemo(() => hasReview && !doc.loading ? reviewFingerprint(doc.text) : undefined, [hasReview, doc.loading, doc.text]);
  const changed = fingerprint !== undefined && entry?.fingerprint !== fingerprint;
  const format = useMemo(() => new Intl.DateTimeFormat(language, { dateStyle: "short", timeStyle: "short" }), [language]);

  const tasks = useAiTaskQueue();
  const task = tasks.findLast(item => item.dedupeKey === reviewTaskKey(doc.ref));
  const pending = taskPending(task);
  const hasText = useMemo(() => hasReviewText(doc), [doc.kind, doc.text]);
  const runnable = !doc.loading && hasText && !pending && !past;

  function start() {
    if (!runnable) return;
    enqueueReview(net.send, doc, rubric, language);
  }

  function save() {
    if (!entry || !score) return;
    const title = entry.title ? t("score.noteTitle", { title: entry.title }) : t("score.review");
    onSaveToNote(title, reviewMarkdown(entry, score, language, t));
  }

  const progress = pending && task && <div class="score-review-progress">
    <span role="status">
      {task.status === "queued" ? t("score.queued") : task.status === "cancelling" ? t("score.cancelling") :
        task.progress.chars ? t("score.received", { count: task.progress.chars.toLocaleString(language) }) :
          t("score.sending", { count: (task.progress.total ?? 0).toLocaleString(language) })}
    </span>
    <button type="button" class="score-review-button" disabled={task.status === "cancelling"} onClick={() => cancelAiTask(task.id)}>{t("score.cancel")}</button>
  </div>;
  const error = task?.status === "failed" && <div class="score-review-progress">
    <span role="alert">{task.error === "AI_INVALID_RESPONSE" ? t("score.invalidResponse") :
      task.error === "REVIEW_STORAGE_FAILED" ? t("score.storageFailed") : t("score.failed")}</span>
    <button type="button" class="score-review-button" disabled={!runnable} onClick={start}>{t("score.retry")}</button>
  </div>;

  return <div class="score-review">
    {doc.kind === "note" && <div class="score-review-rubric-row">
      <div class="score-review-pills" role="group" aria-label={t("score.rubric")}>
        {(Object.keys(SCORE_RUBRICS) as RubricId[]).map(id => <button
          key={id} type="button" aria-pressed={(past ? entry?.rubric : rubric) === id}
          disabled={pending || past} onClick={() => setPickedRubric(id)}
        >{t(`score.rubric.${id}`)}</button>)}
      </div>
      {entry && <DuplicateList text={doc.text} />}
    </div>}

    {!entry || !score ? <div class="score-review-empty">
      {doc.loading ? <span role="status">{t("score.extracting")}</span> : progress || error || !loading && (
        <button type="button" class="score-review-start" disabled={!runnable} onClick={start}>{t("score.start")}</button>
      )}
    </div> : <>
      <div class="score-review-header-area" ref={historyControls}>
        <div class="score-review-header">
          <div class="score-review-verdict">
            <strong class="score-review-total" aria-label={t("score.total", { score: score.total })}>{score.total}</strong>
            <span class="score-review-decision" data-band={score.decision}>{score.decision}</span>
            {delta !== undefined && <span class="score-review-delta" data-direction={Math.sign(delta)}
              aria-label={t("score.delta", { score: delta > 0 ? `+${delta}` : delta })}
              title={t("score.delta", { score: delta > 0 ? `+${delta}` : delta })}>
              {delta > 0 ? `▲${delta}` : delta < 0 ? `▼${-delta}` : 0}
            </span>}
            <span class="score-review-confidence">{t("score.confidence", { score: Math.round(score.confidence * 100) })}</span>
          </div>
          <div class="score-review-actions">
            <button ref={historyButton} type="button" class="score-review-icon" title={t("score.history")} aria-label={t("score.history")}
              disabled={versions.length < 2} aria-expanded={showHistory} onClick={() => setShowHistory(open => !open)}>
              <Icon name="history" size={16} />
            </button>
            <button type="button" class="score-review-icon" title={t("score.save")} aria-label={t("score.save")} onClick={save}>
              <Icon name="note" size={16} />
            </button>
            <button type="button" class="score-review-icon" title={t("score.rerun")} aria-label={t("score.rerun")} disabled={!runnable} onClick={start}>
              <Icon name="reset" size={16} />
            </button>
          </div>
        </div>
        {(showHistory || past) && <div class="score-review-history">
          {showHistory ? <select autoFocus aria-label={t("score.history")} value={entry.id} onChange={event => {
            setSelected(event.currentTarget.value === latest?.id ? null : event.currentTarget.value);
            setShowHistory(false);
            historyButton.current?.focus();
          }}>
            {versions.map((version, index) => <option key={version.id} value={version.id}>
              {index === 0 ? `${t("score.latest")} · ` : ""}{format.format(version.at)} · {t(`score.rubric.${version.rubric}`)} · {storedReviewScore(version).total}
            </option>)}
          </select> : <button type="button" class="score-review-button" onClick={() => setSelected(null)}>
            {format.format(entry.at)} · {t("score.backToLatest")}
          </button>}
        </div>}
      </div>
      <div class="score-review-scale" aria-hidden="true">
        {[...DECISION_BANDS].reverse().map(({ decision, min }, index) => <span key={decision}
          style={{ flexGrow: (DECISION_BANDS.at(-2 - index)?.min ?? 100) - min }} />)}
        <i style={{ insetInlineStart: `clamp(0px, ${score.total}%, calc(100% - 3px))` }} />
      </div>
      {(changed || (doc.kind === "note" && !past && rubric !== entry.rubric)) && <div class="score-review-meta">
        {changed && <span>{t("score.changed")}</span>}
        {doc.kind === "note" && !past && rubric !== entry.rubric && <span>
          {t("score.scoredRubric", { name: t(`score.rubric.${entry.rubric}`) })}
        </span>}
      </div>}
      {progress}
      {error}
      <ReviewDetails key={entry.id} {...{ doc, net, language, entry, score, tasks, onLocateQuote }} sourceMatches={fingerprint === entry.fingerprint} />
    </>}
  </div>;
}

function DuplicateList({ text }: { text: string }) {
  const t = useT();
  const [scanned, setScanned] = useState(text);
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(30);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  usePopoverDismiss(ref, open, () => {
    if (ref.current?.contains(document.activeElement)) button.current?.focus();
    setOpen(false);
  });
  useEffect(() => {
    const timer = setTimeout(() => setScanned(text), 400);
    return () => clearTimeout(timer);
  }, [text]);
  const matches = useMemo(() => findDuplicateSentences(splitBlocks(scanned)), [scanned]);
  const label = t("score.duplicates", { count: matches.length });
  return <div class="score-review-duplicates" ref={ref}>
    <button ref={button} type="button" class="score-review-icon" title={label} aria-label={label} aria-expanded={open}
      onClick={() => setOpen(value => !value)}><Icon name="content-copy" size={15} />{matches.length}</button>
    {open && <div class="score-review-duplicate-list">
      {matches.length ? <ul>
        {matches.slice(0, limit).map(({ a, b }, index) => <li key={index}><div>{a.sentence}</div><div>{b.sentence}</div></li>)}
      </ul> : <div>{t("score.noDuplicates")}</div>}
      {matches.length > limit && <button type="button" class="score-review-button" onClick={() => setLimit(value => value + 30)}>
        {t("score.more")}
      </button>}
    </div>}
  </div>;
}
