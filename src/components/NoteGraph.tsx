import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import { templateSettings } from "../lib/dailyNotes";
import type { Folder, NoteMeta } from "../lib/mistlib";
import { readNoteBodies } from "../lib/noteBodies";
import { buildNoteLinks, layoutNoteGraph, nearbyNoteIds, visibleGraphNotes, type NoteLink } from "../lib/noteGraph";
import { Icon } from "./Icon";
import "../styles/note-graph.css";

export interface NoteGraphProps {
  activeId: string | null;
  notes: NoteMeta[];
  folders: Folder[];
  icons: Record<string, string>;
  onOpen(id: string, options: { newTab: boolean }): void;
}

const fitted = { x: 0, y: 0, zoom: 1 };
const minZoom = 0.5;
const maxZoom = 6;

export function NoteGraph({ activeId, notes, folders, icons, onOpen }: NoteGraphProps) {
  const t = useT();
  const { folderId } = templateSettings.use();
  const [nearby, setNearby] = useState(false);
  const [result, setResult] = useState<{ notes: NoteMeta[]; visible: NoteMeta[]; links: NoteLink[] }>();
  const [camera, setCamera] = useState(fitted);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<SVGSVGElement>(null);
  const drag = useRef<{ pointer: number; x: number; y: number }>();

  const regular = useMemo(() => visibleGraphNotes(notes, folders, null), [notes, folders, folderId]);
  const exceptional = regular.some(note => note.id === activeId) ? undefined : notes.find(note => note.id === activeId);
  const visible = useMemo(() => exceptional ? [...regular, exceptional] : regular, [regular, exceptional]);
  useEffect(() => {
    const controller = new AbortController();
    const shownIds = new Set(visible.map(note => note.id));
    void readNoteBodies(visible, controller.signal).then(bodies => {
      if (controller.signal.aborted) return;
      const links = buildNoteLinks(notes, bodies).filter(({ from, to }) => shownIds.has(from) && shownIds.has(to));
      setResult({ notes, visible, links });
    });
    return () => controller.abort();
  }, [notes, visible]);

  const current = result?.notes === notes && result.visible === visible ? result : undefined;
  const nearbyId = nearby ? activeId : null;
  const scope = useMemo(() => {
    if (!current) return { notes: [], links: [] };
    if (nearbyId === null) return { notes: visible, links: current.links };
    const neighbors = nearbyNoteIds(nearbyId, current.links);
    return {
      notes: visible.filter(note => neighbors.has(note.id)),
      links: current.links.filter(({ from, to }) => neighbors.has(from) && neighbors.has(to)),
    };
  }, [current, visible, nearbyId]);

  const layout = useMemo(() => {
    const positions = layoutNoteGraph(scope.notes.map(note => note.id), scope.links);
    const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (const { x, y } of positions.values()) {
      bounds.left = Math.min(bounds.left, x);
      bounds.top = Math.min(bounds.top, y);
      bounds.right = Math.max(bounds.right, x);
      bounds.bottom = Math.max(bounds.bottom, y);
    }
    return { positions, bounds };
  }, [scope]);
  useLayoutEffect(() => setCamera(fitted), [layout]);

  function zoomBy(factor: number, x = 0, y = 0) {
    setCamera(previous => {
      const zoom = Math.max(minZoom, Math.min(maxZoom, previous.zoom * factor));
      const ratio = zoom / previous.zoom;
      return { x: x + (previous.x - x) * ratio, y: y + (previous.y - y) * ratio, zoom };
    });
  }

  useLayoutEffect(() => {
    const element = canvas.current;
    const container = viewport.current;
    if (!element || !container) return;
    const observer = new ResizeObserver(([entry]) => setSize({
      width: entry.contentRect.width,
      height: entry.contentRect.height,
    }));
    observer.observe(container);

    const onWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const step = event.deltaMode === 0 ? event.deltaY * 0.002 : event.deltaY * 0.045;
      zoomBy(Math.exp(-step), event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      observer.disconnect();
      element.removeEventListener("wheel", onWheel);
    };
  }, []);

  const { width, height } = size;
  const { bounds, positions } = layout;
  const labelLength = width < 225 ? 6 : 11;
  const horizontalMargin = Math.min(width * 0.52, 14 * labelLength + 8);
  const verticalMargin = Math.min(height * 0.7, 52);
  const fit = Math.min(1,
    (width - horizontalMargin) / Math.max(1, bounds.right - bounds.left),
    (height - verticalMargin) / Math.max(1, bounds.bottom - bounds.top),
  );
  const scale = Math.max(0, fit) * camera.zoom;
  const centerX = (bounds.left + bounds.right) / 2;
  const centerY = (bounds.top + bounds.bottom) / 2;
  const xAt = (x: number) => width / 2 + camera.x + (x - centerX) * scale;
  const yAt = (y: number) => height / 2 - 6 + camera.y + (y - centerY) * scale;

  function openNode(id: string, event: JSX.TargetedMouseEvent<SVGGElement>) {
    if (event.type === "auxclick" && event.button !== 1) return;
    event.preventDefault();
    onOpen(id, { newTab: event.button === 1 || event.metaKey || event.ctrlKey });
  }

  return (
    <div class="note-graph" aria-busy={!current}>
      <div class="note-graph-controls">
        <button type="button" aria-pressed={nearbyId === null} onClick={() => setNearby(false)}>{t("graph.all")}</button>
        <button type="button" aria-pressed={nearbyId !== null} disabled={activeId === null} onClick={() => setNearby(true)}>{t("graph.nearby")}</button>
        <span class="note-graph-spacer" />
        <button type="button" class="note-graph-zoom" title={t("graph.zoomOut")} aria-label={t("graph.zoomOut")}
          disabled={camera.zoom <= minZoom} onClick={() => zoomBy(1 / 1.25)}>−</button>
        <button type="button" class="note-graph-zoom" title={t("graph.zoomIn")} aria-label={t("graph.zoomIn")}
          disabled={camera.zoom >= maxZoom} onClick={() => zoomBy(1.25)}><Icon name="add" size={16} /></button>
        <button type="button" class="note-graph-zoom" title={t("graph.fit")} aria-label={t("graph.fit")}
          onClick={() => setCamera(fitted)}><Icon name="reset" size={16} /></button>
      </div>
      <div class="note-graph-viewport" ref={viewport}>
        {current && scope.notes.length === 0 && <p class="note-graph-empty">{t("graph.empty")}</p>}
        <svg ref={canvas} class="note-graph-canvas" role="group" aria-label={t("graph.links")}
          onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
          onPointerDown={event => {
            if (event.button !== 0 || drag.current || (event.target instanceof Element && event.target.closest(".note-graph-node"))) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
          }}
          onPointerMove={event => {
            const last = drag.current;
            if (!last || last.pointer !== event.pointerId) return;
            const x = event.clientX - last.x;
            const y = event.clientY - last.y;
            drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
            setCamera(previous => ({ ...previous, x: previous.x + x, y: previous.y + y }));
          }}
          onLostPointerCapture={event => { if (drag.current?.pointer === event.pointerId) drag.current = undefined; }}>
          {width > 0 && height > 0 && (
            <>
              {scope.links.map(({ from, to }) => {
                const a = positions.get(from)!;
                const b = positions.get(to)!;
                return <line key={JSON.stringify([from, to])} class="note-graph-link"
                  data-active={activeId === from || activeId === to} aria-hidden="true"
                  x1={xAt(a.x)} y1={yAt(a.y)} x2={xAt(b.x)} y2={yAt(b.y)} />;
              })}
              {scope.notes.map(note => {
                const point = positions.get(note.id)!;
                const x = xAt(point.x);
                const y = yAt(point.y);
                const title = note.title || t("pageTitle.placeholder");
                const letters = Array.from(title);
                const label = letters.length > labelLength ? `${letters.slice(0, labelLength).join("")}…` : title;
                const icon = Object.hasOwn(icons, note.id) ? icons[note.id] : undefined;
                const selected = activeId === note.id;
                return (
                  <g key={note.id} class="note-graph-node" role="button" tabindex={0} aria-label={title}
                    data-active={selected} aria-current={selected ? "page" : undefined}
                    onClick={event => openNode(note.id, event)} onAuxClick={event => openNode(note.id, event)}
                    onFocus={event => {
                      if (event.currentTarget.matches(":focus-visible") &&
                        (x < 12 || x > width - 12 || y < 12 || y > height - 24)) {
                        setCamera(previous => ({ ...previous, x: previous.x + width / 2 - x, y: previous.y + height / 2 - y }));
                      }
                    }}
                    onKeyDown={event => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      if (!event.repeat) onOpen(note.id, { newTab: event.ctrlKey || event.metaKey });
                    }}>
                    <title>{title}</title>
                    <circle cx={x} cy={y} r={selected ? 11 : 9} />
                    {icon ? <text x={x} y={y} class="note-graph-icon" aria-hidden="true">{icon}</text> :
                      <svg x={x - 6} y={y - 6} width="12" height="12" aria-hidden="true"><Icon name="note" size={12} /></svg>}
                    <text x={x} y={y + 23} class="note-graph-label" aria-hidden="true">{label}</text>
                  </g>
                );
              })}
            </>
          )}
        </svg>
      </div>
    </div>
  );
}
