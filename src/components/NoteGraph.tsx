import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import { templateSettings } from "../lib/dailyNotes";
import type { Point } from "../lib/graphSimulation";
import type { Folder, NoteMeta } from "../lib/mistlib";
import { readNoteBodies } from "../lib/noteBodies";
import { buildNoteLinks, nearbyNoteIds, visibleGraphNotes, type NoteLink } from "../lib/noteGraph";
import { Icon } from "./Icon";
import { GraphView, type GraphNoteLabel } from "./noteGraph/graphView";
import "../styles/note-graph.css";

export interface NoteGraphProps {
  activeId: string | null;
  notes: NoteMeta[];
  folders: Folder[];
  icons: Record<string, string>;
  onOpen(id: string, options: { newTab: boolean }): void;
}

/** Node positions survive closing the graph or switching to another tab. */
const remembered = new Map<string, Point>();

const arrows: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

export function NoteGraph({ activeId, notes, folders, icons, onOpen }: NoteGraphProps) {
  const t = useT();
  const { folderId } = templateSettings.use();
  const [nearby, setNearby] = useState(false);
  const [links, setLinks] = useState<NoteLink[]>();
  const [limits, setLimits] = useState({ min: false, max: false });
  const [tabStop, setTabStop] = useState<string | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<GraphView>();
  const open = useRef(onOpen);
  open.current = onOpen;

  const regular = useMemo(() => visibleGraphNotes(notes, folders, null), [notes, folders, folderId]);
  const exceptional = regular.some(note => note.id === activeId) ? undefined : notes.find(note => note.id === activeId);
  const visible = useMemo(() => exceptional ? [...regular, exceptional] : regular, [regular, exceptional]);
  // The previous links stay on screen while a save is read back.
  useEffect(() => {
    const controller = new AbortController();
    void readNoteBodies(visible, controller.signal).then(bodies => {
      if (!controller.signal.aborted) setLinks(buildNoteLinks(notes, bodies));
    });
    return () => controller.abort();
  }, [notes, visible]);

  const nearbyId = nearby ? activeId : null;
  const shown = useMemo(() => {
    if (!links) return [];
    if (nearbyId === null) return visible;
    const visibleIds = new Set(visible.map(note => note.id));
    const neighbors = nearbyNoteIds(nearbyId, links.filter(({ from, to }) => visibleIds.has(from) && visibleIds.has(to)));
    return visible.filter(note => neighbors.has(note.id));
  }, [links, visible, nearbyId]);
  const untitled = t("pageTitle.placeholder");

  useLayoutEffect(() => {
    const created = new GraphView(canvas.current!, remembered, {
      onOpen: (id, options) => open.current(id, options),
      onZoomLimits: setLimits,
    });
    view.current = created;
    return () => {
      view.current = undefined;
      created.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    if (!links) return;
    const labels = new Map<string, GraphNoteLabel>(shown.map(note => [note.id, {
      title: note.title || untitled,
      icon: Object.hasOwn(icons, note.id) ? icons[note.id] : undefined,
    }]));
    view.current?.setGraph(labels, links);
  }, [shown, links, icons, untitled]);
  useLayoutEffect(() => view.current?.setActive(activeId), [activeId]);
  useLayoutEffect(() => view.current?.fit(), [nearbyId]);

  // One Tab stop for the whole graph; the arrow keys move between notes.
  const tabStopId = [tabStop, activeId].find(id => shown.some(note => note.id === id)) ?? shown[0]?.id;

  function onNoteKeyDown(id: string, event: JSX.TargetedKeyboardEvent<HTMLButtonElement>) {
    const arrow = arrows[event.key];
    if (!arrow || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const next = view.current?.neighborInDirection(id, ...arrow);
    if (next === undefined) return;
    canvas.current?.querySelector<HTMLButtonElement>(`[data-note="${CSS.escape(next)}"]`)?.focus();
  }

  return (
    <div class="note-graph" aria-busy={!links}>
      <div class="note-graph-controls">
        <button type="button" aria-pressed={nearbyId === null} onClick={() => setNearby(false)}>{t("graph.all")}</button>
        <button type="button" aria-pressed={nearbyId !== null} disabled={activeId === null} onClick={() => setNearby(true)}>{t("graph.nearby")}</button>
        <span class="note-graph-spacer" />
        <button type="button" class="note-graph-zoom" title={t("graph.zoomOut")} aria-label={t("graph.zoomOut")}
          disabled={limits.min} onClick={() => view.current?.zoomBy(1 / 1.4)}>−</button>
        <button type="button" class="note-graph-zoom" title={t("graph.zoomIn")} aria-label={t("graph.zoomIn")}
          disabled={limits.max} onClick={() => view.current?.zoomBy(1.4)}><Icon name="add" size={16} /></button>
        <button type="button" class="note-graph-zoom" title={t("graph.fit")} aria-label={t("graph.fit")}
          onClick={() => view.current?.fit()}><Icon name="reset" size={16} /></button>
      </div>
      <div class="note-graph-viewport">
        {links && shown.length === 0 && <p class="note-graph-empty">{t("graph.empty")}</p>}
        <canvas ref={canvas} class="note-graph-canvas" role="group" aria-label={t("graph.links")}>
          {/* Not painted, but reachable by keyboard and screen readers. */}
          {shown.map(note => (
            <button key={note.id} type="button" data-note={note.id} tabIndex={note.id === tabStopId ? 0 : -1}
              aria-current={note.id === activeId ? "page" : undefined}
              onFocus={() => {
                setTabStop(note.id);
                view.current?.setKeyboardFocus(note.id);
              }}
              onBlur={() => view.current?.setKeyboardFocus(null)}
              onKeyDown={event => onNoteKeyDown(note.id, event)}
              onClick={event => onOpen(note.id, { newTab: event.ctrlKey || event.metaKey })}>
              {note.title || untitled}
            </button>
          ))}
        </canvas>
      </div>
    </div>
  );
}
