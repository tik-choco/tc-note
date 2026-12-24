import { useId, useMemo } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import { studyStore, useStudy } from "../lib/study/store";
import { GAP_Y, NODE_H, NODE_W, layoutStory, pointPages } from "../lib/study/study";
import type { StudyPoint } from "../lib/study/types";
import "../styles/paper-study.css";

export interface PaperStoryGraphProps {
  fileId: string;
  title: string;
  onGoToPage(page: number): void;
}

const PAD = 16;
const BACK_PAD = 48;

function firstPointPage(points: StudyPoint[]): number {
  let first = Infinity;
  for (const point of points) first = Math.min(first, ...pointPages(point), firstPointPage(point.children));
  return first;
}

export function PaperStoryGraph({ fileId, title, onGoToPage }: PaperStoryGraphProps) {
  const t = useT();
  const study = useStudy(fileId);
  const loading = studyStore.useLoading();
  const arrow = useId();
  const layout = useMemo(() => study && layoutStory(study.nodes, study.edges), [study]);
  if (!study || !layout) return <div class="paper-study-graph paper-study-graph--empty">{!loading && t("study.graphEmpty")}</div>;

  const positions = new Map(layout.nodes.map(position => [position.node.id, position]));
  const width = layout.width + PAD * 2 + (layout.back.size ? BACK_PAD : 0);
  const height = layout.height + PAD * 2;
  return <div class="paper-study-graph" role="group" aria-label={`${t("study.flow")} · ${title}`}>
    <svg class="paper-study-graph-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      <defs>
        <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path class="paper-study-graph-arrow" d="M0 0 L10 5 L0 10 Z" />
        </marker>
      </defs>
      {study.edges.map(edge => {
        const from = positions.get(edge.from);
        const to = positions.get(edge.to);
        if (!from || !to) return null;
        const back = layout.back.has(edge);
        const key = `${edge.from}>${edge.to}`;
        const x1 = from.x + PAD + (back ? NODE_W : NODE_W / 2);
        const y1 = from.y + PAD + (back ? NODE_H / 2 : NODE_H);
        const x2 = to.x + PAD + (back ? NODE_W : NODE_W / 2);
        const y2 = to.y + PAD + (back ? NODE_H / 2 : 0);
        const bulge = layout.width + PAD + BACK_PAD - 12;
        const bend = Math.max(GAP_Y * 0.6, (y2 - y1) / 2);
        const d = back
          ? `M${x1} ${y1} C${bulge} ${y1} ${bulge} ${y2} ${x2} ${y2}`
          : `M${x1} ${y1} C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`;
        return <g class="paper-study-graph-edge" key={key}>
          <path d={d} marker-end={`url(#${arrow})`} />
          {edge.label && <text x={back ? bulge - 8 : (x1 + x2) / 2} y={back ? (y1 + y2) / 2 : y2 - GAP_Y / 2}
            text-anchor={back ? "end" : "middle"} dominant-baseline="middle">{edge.label}</text>}
        </g>;
      })}
      {layout.nodes.map(({ node, x, y }) => {
        const page = node.pages[0] ?? firstPointPage(study.tree[node.id]);
        const canJump = Number.isFinite(page);
        const kind = t(`study.kind.${node.kind}`);
        return <foreignObject key={node.id} x={x + PAD} y={y + PAD} width={NODE_W} height={NODE_H}>
          <button type="button" class="paper-study-graph-node" title={node.summary || node.label} disabled={!canJump}
            aria-label={canJump ? `${kind} · ${node.label} · ${t("study.page", { page })}` : `${kind} · ${node.label}`}
            onClick={() => { if (canJump) onGoToPage(page); }}>
            <span>{kind}</span>
            <strong>{node.label}</strong>
          </button>
        </foreignObject>;
      })}
    </svg>
  </div>;
}
