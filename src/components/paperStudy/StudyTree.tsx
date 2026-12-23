import { useMemo } from "preact/hooks";
import { useT } from "../../hooks/useAppSettings";
import { pointPages, pointQuestions } from "../../lib/study/study";
import type { StoryNode, Study, StudyPoint, StudyTarget } from "../../lib/study/types";
import { Icon } from "../Icon";

interface StudyTreeProps {
  study: Study;
  collapsed: ReadonlySet<string>;
  fresh: ReadonlySet<string>;
  target: StudyTarget | undefined;
  onToggle(id: string): void;
  onTarget(nodeId: string, point: StudyPoint): void;
  onPage(page: number): void;
}

function Twisty({ open, onToggle }: { open: boolean; onToggle(): void }) {
  const t = useT();
  const label = t(open ? "study.collapse" : "study.expand");
  return <button type="button" class="paper-study-icon" title={label} aria-label={label} aria-expanded={open} onClick={onToggle}>
    <Icon name={open ? "chevron-down" : "chevron-right"} size={14} />
  </button>;
}

function PageLinks({ pages, onPage }: { pages: number[]; onPage(page: number): void }) {
  const t = useT();
  if (!pages.length) return null;
  return <span class="paper-study-pages">
    {pages.map(page => <button type="button" class="paper-study-page" key={page} onClick={() => onPage(page)}>
      {t("study.page", { page })}
    </button>)}
  </span>;
}

type TreeControls = Omit<StudyTreeProps, "study">;

function Points({ points, nodeId, depth, questions, controls }: {
  points: StudyPoint[];
  nodeId: string;
  depth: number;
  questions: Map<string, string>;
  controls: TreeControls;
}) {
  const t = useT();
  const focusLabel = t("study.focus");
  const { collapsed, fresh, target, onToggle, onTarget, onPage } = controls;
  let previous: string[] = [];

  return <ul class={`paper-study-points${depth >= 3 ? " paper-study-points--deep" : ""}`}>
    {points.map(point => {
      const ids = pointQuestions(point);
      const prompts = ids.filter(id => !previous.includes(id));
      previous = ids;
      const branch = point.children.length > 0;
      const open = branch && !collapsed.has(point.id);
      return <li key={point.id} data-study-point={point.id}>
        <div class={`paper-study-point${fresh.has(point.id) ? " paper-study-point--fresh" : ""}`}>
          {branch && <Twisty open={open} onToggle={() => onToggle(point.id)} />}
          <div class="paper-study-point-text">
            {prompts.map(id => questions.has(id) && <div key={id} class="paper-study-question">{questions.get(id)}</div>)}
            <div>{point.text}</div>
          </div>
          <PageLinks pages={pointPages(point)} onPage={onPage} />
          <button type="button" class="paper-study-icon paper-study-probe" aria-label={focusLabel} title={focusLabel}
            aria-pressed={target?.pointId === point.id} onClick={() => onTarget(nodeId, point)}>↳</button>
        </div>
        {open && <Points points={point.children} nodeId={nodeId} depth={depth + 1} questions={questions} controls={controls} />}
      </li>;
    })}
  </ul>;
}

function StudyBranch({ node, points, questions, controls }: {
  node: StoryNode;
  points: StudyPoint[];
  questions: Map<string, string>;
  controls: TreeControls;
}) {
  const t = useT();
  const open = !controls.collapsed.has(node.id);
  const kind = t(`study.kind.${node.kind}`);
  return <li data-study-node={node.id} class="paper-study-branch">
    <div class="paper-study-branch-heading">
      {points.length > 0 && <Twisty open={open} onToggle={() => controls.onToggle(node.id)} />}
      <strong>{node.label === kind ? kind : <>{kind} <span>· {node.label}</span></>}</strong>
      <PageLinks pages={node.pages.slice(0, 1)} onPage={controls.onPage} />
    </div>
    {open && (points.length > 0
      ? <Points points={points} nodeId={node.id} depth={1} questions={questions} controls={controls} />
      : <div class="paper-study-branch-summary">{node.summary}</div>)}
  </li>;
}

export function StudyTree({ study, ...controls }: StudyTreeProps) {
  const questions = useMemo(() => new Map(study.questions.map(question => [question.id, question.text])), [study.questions]);
  return <ul class="paper-study-branches">
    {study.nodes.map(node => <StudyBranch key={node.id} node={node} points={study.tree[node.id] || []}
      questions={questions} controls={controls} />)}
  </ul>;
}
