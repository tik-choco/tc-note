import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { useAiTaskQueue } from "../hooks/useAiTaskQueue";
import { useT } from "../hooks/useAppSettings";
import type { UseLlmNetResult } from "../hooks/useLlmNet";
import { cancelAiTask, dismissAiTask } from "../lib/aiTaskQueue";
import type { Language } from "../lib/appSettings";
import { studyToMarkdown } from "../lib/study/markdown";
import { enqueueStudy, retryStudyTask, studyTasks } from "../lib/study/run";
import { studyStore, undoTidy, useStudyEntry } from "../lib/study/store";
import { ancestorsOf, branchAddedCount, findPoint, hasStudyText } from "../lib/study/study";
import type { StudyPoint, StudyTarget } from "../lib/study/types";
import { isImeComposing } from "../lib/util";
import { Icon } from "./Icon";
import { StudyTree } from "./paperStudy/StudyTree";
import "../styles/paper-study.css";

export interface PaperStudyProps {
  net: UseLlmNetResult;
  language: Language;
  fileId: string;
  title: string;
  text: string | null;
  textError: boolean;
  selection: { text: string; page: number | null } | null;
  onClearSelection(): void;
  onGoToPage(page: number): void;
  onSaveToNote(title: string, markdown: string): void;
  expanded: boolean;
}

const preview = (text: string) => text.length > 140 ? `${text.slice(0, 140)}…` : text;

export function PaperStudy(props: PaperStudyProps) {
  return <StudyPanel key={props.fileId} {...props} />;
}

function StudyPanel({ net, language, fileId, title, text, textError, selection, onClearSelection, onGoToPage, onSaveToNote, expanded }: PaperStudyProps) {
  const t = useT();
  const entry = useStudyEntry(fileId);
  const loading = studyStore.useLoading();
  const study = entry?.study;
  const queue = useAiTaskQueue();
  const tasks = studyTasks(queue, fileId);
  const pending = tasks.filter(task => task.status === "queued" || task.status === "running" || task.status === "cancelling");
  const active = pending[0];
  const failure = tasks.findLast(task => task.status === "failed");
  const recent = study && tasks.findLast(task => task.status === "complete" && task.result?.added?.length);
  const tidyResult = tasks.findLast(task => task.status === "complete" && task.result?.tidyOps !== undefined);
  const fresh = useMemo(() => new Set(recent?.result?.added), [recent]);

  const [undoFailed, setUndoFailed] = useState(false);
  const [question, setQuestion] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [nodeId, setNodeId] = useState<string>();
  const [target, setTarget] = useState<StudyTarget>();
  const [jump, setJump] = useState<{ nodeId: string; pointId?: string }>();
  const treeRef = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const ready = !textError && hasStudyText(text);
  const hasStudy = Boolean(study);
  const source = { fileId, title, text, language, failure: t("study.failed") };
  const selectedNode = study?.nodes.find(node => node.id === nodeId);
  const focusPoint = target?.pointId && study && (
    findPoint(study.tree[target.nodeId] || [], target.pointId)
    ?? study.nodes.map(node => findPoint(study.tree[node.id], target.pointId!)).find(Boolean)
  );

  useEffect(() => {
    if (selection && hasStudy) input.current?.focus();
  }, [selection, hasStudy]);

  useLayoutEffect(() => {
    if (!recent?.result?.nodeId || !study) return;
    const { nodeId, added = [] } = recent.result;
    const ancestors = ancestorsOf(study, added);
    setCollapsed(previous => new Set([...previous].filter(id => !ancestors.has(id))));
    setNodeId(nodeId);
    if (added.length) setJump({ nodeId, pointId: added[0] });
  }, [recent]);

  useLayoutEffect(() => {
    const container = treeRef.current;
    if (!jump || !container) return;
    const selector = jump.pointId
      ? `[data-study-point="${CSS.escape(jump.pointId)}"]`
      : `[data-study-node="${CSS.escape(jump.nodeId)}"]`;
    const row = container.querySelector<HTMLElement>(selector);
    if (row) container.scrollTop += row.getBoundingClientRect().top - container.getBoundingClientRect().top;
  }, [jump]);

  function toggle(id: string) {
    setCollapsed(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  function chooseBranch(id: string) {
    setNodeId(id);
    setCollapsed(previous => {
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
    setJump({ nodeId: id });
  }

  function chooseTarget(id: string, point: StudyPoint) {
    if (target?.pointId === point.id) setTarget(undefined);
    else {
      setTarget({ nodeId: id, pointId: point.id });
      setNodeId(id);
      input.current?.focus();
    }
  }

  function ask(preset?: string) {
    const prompt = (preset ?? question).trim() || (selection?.text.trim() ? t("study.explainSelection") : "");
    if (!ready || !study || !prompt) return;
    enqueueStudy(net.send, source, {
      kind: "ask",
      question: prompt,
      target: focusPoint ? target : selectedNode && { nodeId: selectedNode.id },
      selection: selection ? { text: selection.text.slice(0, 1500), page: selection.page } : undefined,
    });
    if (!preset) setQuestion("");
    setTarget(undefined);
    if (selection) onClearSelection();
  }

  function save() {
    if (!study) return;
    onSaveToNote(t("study.noteTitle", { title }), studyToMarkdown(title, study, {
      kind: kind => t(`study.kind.${kind}`),
      page: page => t("study.page", { page }),
    }));
  }

  const progress = active && <div class="paper-study-status">
    <span role="status">{active.status === "queued" ? t("study.queued") : active.status === "cancelling"
      ? t("study.cancelling") : t("study.running")}</span>
    {active.status === "running" && Boolean(active.progress.chars) &&
      <span>{t("study.received", { count: active.progress.chars!.toLocaleString(language) })}</span>}
    {active.status !== "cancelling" && <button type="button" class="paper-study-action" onClick={() => cancelAiTask(active.id)}>
      {t("study.cancel")}
    </button>}
  </div>;
  const error = failure && <div class="paper-study-status paper-study-status--error">
    <span role="alert">{failure.error}</span>
    <button type="button" class="paper-study-action" onClick={() => retryStudyTask(failure.id, net.send, source)}>{t("study.retry")}</button>
    <button type="button" class="paper-study-icon" title={t("study.dismiss")} aria-label={t("study.dismiss")} onClick={() => dismissAiTask(failure.id)}>
      <Icon name="close" size={14} />
    </button>
  </div>;
  const textStatus = !ready && <p class="paper-study-status" role="status">
    {t(textError ? "study.textError" : text === null ? "study.extraction" : "study.noText")}
  </p>;

  if (!study) return <section class="paper-study paper-study--empty">
    {!loading && <button type="button" class="paper-study-action paper-study-action--primary" disabled={!ready || !!active}
      onClick={() => enqueueStudy(net.send, source, { kind: "build" })}>{t("study.start")}</button>}
    {progress}
    {error}
    {textStatus}
  </section>;

  const currentId = selectedNode?.id ?? study.nodes[0]?.id;
  const tidying = pending.some(task => task.dedupeKey?.endsWith(":tidy"));
  const counts = study.nodes.map(node => branchAddedCount(study.tree[node.id] || []));
  return <section class={`paper-study${expanded ? " paper-study--expanded" : ""}`}>
    <header class="paper-study-header">
      <div class="paper-study-actions">
        <button type="button" class="paper-study-icon" title={t("study.tidy")} aria-label={t("study.tidy")} disabled={tidying}
          onClick={() => enqueueStudy(net.send, source, { kind: "tidy" })}><Icon name="list" size={15} /></button>
        {entry?.beforeTidy && <button type="button" class="paper-study-icon" title={t("study.undo")} aria-label={t("study.undo")}
          onClick={() => { undoTidy(fileId).then(() => setUndoFailed(false), () => setUndoFailed(true)); }}><Icon name="reset" size={15} /></button>}
        <button type="button" class="paper-study-icon" title={t("study.save")} aria-label={t("study.save")} onClick={save}>
          <Icon name="note" size={15} />
        </button>
      </div>
      <p class="paper-study-thesis">{study.thesis}</p>
      <nav class="paper-study-flow" aria-label={t("study.flow")}>
        {study.nodes.map((node, index) => <div key={node.id} class="paper-study-flow-step">
          {index > 0 && <span aria-hidden="true">›</span>}
          <button type="button" class="paper-study-chip" aria-current={node.id === currentId ? "true" : undefined}
            title={node.label} onClick={() => chooseBranch(node.id)}>
            {t(`study.kind.${node.kind}`)}{counts[index] > 0 && <strong> +{counts[index]}</strong>}
          </button>
        </div>)}
      </nav>
    </header>
    <div class="paper-study-tree-scroll" ref={treeRef}>
      <StudyTree study={study} collapsed={collapsed} fresh={fresh} target={focusPoint ? target : undefined}
        onToggle={toggle} onTarget={chooseTarget} onPage={onGoToPage} />
    </div>
    <form class="paper-study-composer" onSubmit={event => { event.preventDefault(); ask(); }}>
      {undoFailed && <p class="paper-study-status paper-study-status--error" role="alert">{t("study.failed")}</p>}
      {progress}
      {error}
      {textStatus}
      {tidyResult?.result?.tidyOps === 0 && <p class="paper-study-status" role="status">{t("study.tidyNone")}</p>}
      {focusPoint && <div class="paper-study-context">
        <span><strong>{t("study.focus")}</strong> {preview(focusPoint.text)}</span>
        <button type="button" class="paper-study-icon" title={t("study.clearFocus")} aria-label={t("study.clearFocus")}
          onClick={() => setTarget(undefined)}><Icon name="close" size={14} /></button>
      </div>}
      {selection?.text && <div class="paper-study-context">
        <span><strong>{t("study.selection")}{selection.page !== null && ` ${t("study.page", { page: selection.page })}`}</strong> {preview(selection.text)}</span>
        <button type="button" class="paper-study-icon" title={t("study.clearSelection")} aria-label={t("study.clearSelection")}
          onClick={onClearSelection}><Icon name="close" size={14} /></button>
      </div>}
      {study.followUps.length > 0 && <div class="paper-study-followups" aria-label={t("study.followUps")} role="group">
        {study.followUps.slice(0, 3).map(prompt => <button key={prompt} type="button" class="paper-study-chip" disabled={!ready}
          onClick={() => ask(prompt)}>{prompt}</button>)}
      </div>}
      <div class="paper-study-input-row">
        <textarea ref={input} rows={1} maxLength={2000} value={question} aria-label={t("study.ask")} placeholder={t("study.ask")}
          onInput={event => setQuestion(event.currentTarget.value)}
          onKeyDown={event => {
            if (isImeComposing(event)) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              ask();
            } else if (event.key === "Escape" && (focusPoint || selection)) {
              if (focusPoint) setTarget(undefined);
              else onClearSelection();
              event.stopPropagation();
            }
          }} />
        <button type="submit" class="paper-study-icon" aria-label={t("study.send")} title={t("study.send")}
          disabled={!ready || !(question.trim() || selection?.text.trim())}><Icon name="send" size={16} /></button>
      </div>
    </form>
  </section>;
}
