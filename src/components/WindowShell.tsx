import type { ComponentChildren, JSX } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { useT } from "../hooks/useAppSettings";
import type { useWindowLayout } from "../hooks/useWindowLayout";
import {
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  WINDOW_IDS,
  computeLayout,
  isNotePane,
  dropTarget,
  neighborWindow,
  snapRatio,
  type BarPosition,
  type Box,
  type DropTarget,
  type NotePaneId,
  type Sash,
  type WindowDirection,
  type WindowId,
} from "../lib/windowLayout";
import { Icon } from "./Icon";
import "../styles/windows.css";

export interface WindowShellProps {
  layout: ReturnType<typeof useWindowLayout>;
  labels: Record<WindowId, string>;
  t: ReturnType<typeof useT>;
  menu: (vertical: boolean) => ComponentChildren;
  render: (id: WindowId) => ComponentChildren;
  /** The note pane the other windows follow, when there is more than one. */
  selected: NotePaneId | null;
  onClose: (id: WindowId) => void;
  /** One note pane was dropped onto the middle of another. */
  onMerge: (from: NotePaneId, into: NotePaneId) => void;
}

type Point = { x: number; y: number };
type Gesture =
  | { kind: "window"; id: WindowId }
  | { kind: "bar" }
  | { kind: "sash"; sash: Sash; length: number };
type Drag = Gesture & {
  pointerId: number;
  handle: HTMLElement;
  start: Point;
  moved: boolean;
};
type Preview =
  | { kind: "window"; id: WindowId; point: Point; target: DropTarget | null }
  | { kind: "bar"; edge: BarPosition }
  | { kind: "sash"; path: string };

const FULL_BOX: Box = { x: 0, y: 0, w: 1, h: 1 };
const PANE_INSET = 3;
const MIN_PANE_SIZE = 140 + 2 * PANE_INSET;
const DRAG_THRESHOLD = 5;
const ARROW_DIRECTIONS = new Map<string, WindowDirection>([
  ["ArrowLeft", "left"], ["ArrowRight", "right"], ["ArrowUp", "up"], ["ArrowDown", "down"],
]);
const BAR_EDGES: Record<WindowDirection, BarPosition> = { left: "left", right: "right", up: "top", down: "bottom" };

function percent(fraction: number): string {
  return `${fraction * 100}%`;
}

function paneStyle({ x, y, w, h }: Box): JSX.CSSProperties {
  return {
    left: `calc(${percent(x)} + ${PANE_INSET}px)`,
    top: `calc(${percent(y)} + ${PANE_INSET}px)`,
    width: `calc(${percent(w)} - ${2 * PANE_INSET}px)`,
    height: `calc(${percent(h)} - ${2 * PANE_INSET}px)`,
  };
}

function sashStyle({ box, dir, ratio }: Sash): JSX.CSSProperties {
  const { x, y, w, h } = box;
  if (dir === "row") {
    return { left: percent(x + w * ratio), top: `calc(${percent(y)} + ${PANE_INSET}px)`, height: `calc(${percent(h)} - ${2 * PANE_INSET}px)` };
  }
  return { top: percent(y + h * ratio), left: `calc(${percent(x)} + ${PANE_INSET}px)`, width: `calc(${percent(w)} - ${2 * PANE_INSET}px)` };
}

function splitLength(sash: Sash, area: DOMRect): number {
  return sash.dir === "row" ? sash.box.w * area.width : sash.box.h * area.height;
}

function resizeRatio(ratio: number, length: number, snap: boolean): number {
  const min = length >= 2 * MIN_PANE_SIZE ? Math.max(MIN_SPLIT_RATIO, MIN_PANE_SIZE / length) : MIN_SPLIT_RATIO;
  const next = snap ? snapRatio(ratio, 8 / length) : ratio;
  return Math.max(min, Math.min(1 - min, next));
}

function nearestEdge({ x, y }: Point, rect: DOMRect): BarPosition {
  const top = Math.max(0, y - rect.top);
  const bottom = Math.max(0, rect.bottom - y);
  const left = Math.max(0, x - rect.left);
  const right = Math.max(0, rect.right - x);
  const nearest = Math.min(top, bottom, left, right);
  if (nearest === top) return "top";
  if (nearest === bottom) return "bottom";
  return nearest === left ? "left" : "right";
}

export function WindowShell({ layout, labels, t, menu, render, selected, onClose, onMerge }: WindowShellProps) {
  const { tree, bar, maximized, setRatio } = layout;
  const { panes, sashes } = useMemo(() => computeLayout(tree), [tree]);
  const shellRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);

  const clearDrag = useCallback((): Drag | null => {
    const drag = dragRef.current;
    if (!drag) return null;
    dragRef.current = null;
    setPreview(null);
    if (drag.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);
    return drag;
  }, []);

  const cancelDrag = useCallback(() => {
    const drag = clearDrag();
    if (drag?.kind === "sash" && drag.moved) setRatio(drag.sash.path, drag.sash.ratio);
  }, [clearDrag, setRatio]);

  useEffect(() => {
    function onEscape(event: KeyboardEvent): void {
      if (event.key !== "Escape" || !dragRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancelDrag();
    }
    window.addEventListener("keydown", onEscape, true);
    window.addEventListener("blur", cancelDrag);
    return () => {
      window.removeEventListener("keydown", onEscape, true);
      window.removeEventListener("blur", cancelDrag);
    };
  }, [cancelDrag]);

  function startDrag(event: JSX.TargetedPointerEvent<HTMLElement>, gesture: Gesture): void {
    if (event.button !== 0 || dragRef.current) return;
    const handle = event.currentTarget;
    const { pointerId, clientX, clientY } = event;
    handle.setPointerCapture(pointerId);
    dragRef.current = { ...gesture, pointerId, handle, start: { x: clientX, y: clientY }, moved: false };
    if (gesture.kind === "sash") setPreview({ kind: "sash", path: gesture.sash.path });
  }

  function handleDrag(event: PointerEvent, commit: boolean): void {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const point = { x: event.clientX, y: event.clientY };
    const dx = point.x - drag.start.x;
    const dy = point.y - drag.start.y;

    if (drag.kind === "sash") {
      const delta = drag.sash.dir === "row" ? dx : dy;
      drag.moved ||= delta !== 0;
      if (drag.moved) {
        const ratio = resizeRatio(drag.sash.ratio + delta / drag.length, drag.length, true);
        setRatio(drag.sash.path, ratio, commit);
      }
    } else {
      drag.moved ||= Math.hypot(dx, dy) >= DRAG_THRESHOLD;
      if (drag.moved && drag.kind === "bar" && shellRef.current) {
        const edge = nearestEdge(point, shellRef.current.getBoundingClientRect());
        if (commit) layout.setBar(edge);
        else setPreview({ kind: "bar", edge });
      } else if (drag.moved && drag.kind === "window" && areaRef.current && !maximized) {
        const area = areaRef.current.getBoundingClientRect();
        const target = dropTarget(tree, drag.id, (point.x - area.left) / area.width, (point.y - area.top) / area.height);
        if (commit) {
          if (target?.action === "swap" && isNotePane(drag.id) && isNotePane(target.at)) onMerge(drag.id, target.at);
          else if (target) layout.move(drag.id, target);
        } else {
          setPreview({ kind: "window", id: drag.id, point, target });
        }
      }
    }
    if (commit) clearDrag();
  }

  function cancelPointer(event: PointerEvent): void {
    if (event.pointerId === dragRef.current?.pointerId) cancelDrag();
  }

  function moveBarWithKey(event: KeyboardEvent): void {
    const direction = ARROW_DIRECTIONS.get(event.key);
    if (!direction || dragRef.current) return;
    event.preventDefault();
    layout.setBar(BAR_EDGES[direction]);
  }

  function moveWindowWithKey(event: KeyboardEvent, id: WindowId): void {
    const direction = ARROW_DIRECTIONS.get(event.key);
    if (!direction || maximized || dragRef.current) return;
    event.preventDefault();
    const neighbor = neighborWindow(tree, id, direction);
    if (neighbor) layout.swap(id, neighbor);
  }

  function resizeWithKey(event: KeyboardEvent, sash: Sash): void {
    const direction = ARROW_DIRECTIONS.get(event.key);
    const horizontal = sash.dir === "row";
    if (!direction || (direction === "left" || direction === "right") !== horizontal || dragRef.current || !areaRef.current) return;
    event.preventDefault();
    const delta = direction === "left" || direction === "up" ? -0.02 : 0.02;
    const length = splitLength(sash, areaRef.current.getBoundingClientRect());
    setRatio(sash.path, resizeRatio(sash.ratio + delta, length, false), true);
  }

  const hint = preview?.kind === "window" ? preview.target : null;
  const moveBarLabel = t("window.moveBar");
  return (
    <div
      ref={shellRef}
      class={`win-shell win-shell--${bar}`}
      onPointerMove={event => handleDrag(event, false)}
      onPointerUp={event => handleDrag(event, true)}
      onPointerCancel={cancelPointer}
      onLostPointerCapture={cancelPointer}
    >
      <header class="win-bar">
        <button
          class="win-bar-grip"
          type="button"
          title={moveBarLabel}
          aria-label={moveBarLabel}
          onPointerDown={event => startDrag(event, { kind: "bar" })}
          onKeyDown={moveBarWithKey}
        />
        {menu(bar === "left" || bar === "right")}
      </header>
      <div ref={areaRef} class={preview ? "win-area win-area--live" : "win-area"}>
        {WINDOW_IDS.map(id => {
          const pane = panes[id];
          if (!pane) return null;
          const name = labels[id];
          const isMaximized = maximized === id;
          const moveLabel = t("window.move", { name });
          const maximizeLabel = t(isMaximized ? "window.restore" : "window.maximize");
          const closeLabel = t("window.close");
          return (
            <section
              key={id}
              class={selected === id ? "win win--selected" : "win"}
              data-window={id}
              aria-label={name}
              hidden={maximized !== null && !isMaximized}
              style={paneStyle(isMaximized ? FULL_BOX : pane)}
            >
              <div class="win-top">
                <button
                  class="win-grip"
                  type="button"
                  title={moveLabel}
                  aria-label={moveLabel}
                  onPointerDown={event => { if (!maximized) startDrag(event, { kind: "window", id }); }}
                  onDblClick={() => layout.toggleMaximize(id)}
                  onKeyDown={event => moveWindowWithKey(event, id)}
                />
                <div class="win-tools">
                  <button type="button" title={maximizeLabel} aria-label={maximizeLabel} onClick={() => layout.toggleMaximize(id)}>
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
                      {isMaximized ? <path d="M6 5V2.5h7.5V10H11M2.5 6H10v7.5H2.5z" /> : <rect x="2.5" y="2.5" width="11" height="11" rx="1" />}
                    </svg>
                  </button>
                  <button type="button" title={closeLabel} aria-label={closeLabel} onClick={() => onClose(id)}>
                    <Icon name="close" size={16} />
                  </button>
                </div>
              </div>
              <div class="win-body">{render(id)}</div>
            </section>
          );
        })}
        {!maximized && sashes.map(sash => (
          <div
            key={sash.path}
            class={`win-sash win-sash--${sash.dir}${preview?.kind === "sash" && preview.path === sash.path ? " win-sash--active" : ""}`}
            role="separator"
            tabIndex={0}
            aria-orientation={sash.dir === "row" ? "vertical" : "horizontal"}
            aria-label={t("window.divider")}
            aria-valuemin={MIN_SPLIT_RATIO * 100}
            aria-valuemax={MAX_SPLIT_RATIO * 100}
            aria-valuenow={Math.round(sash.ratio * 100)}
            style={sashStyle(sash)}
            onPointerDown={event => {
              if (!areaRef.current) return;
              const length = splitLength(sash, areaRef.current.getBoundingClientRect());
              if (length > 0) startDrag(event, { kind: "sash", sash, length });
            }}
            onDblClick={() => setRatio(sash.path, 0.5, true)}
            onKeyDown={event => resizeWithKey(event, sash)}
          />
        ))}
        {hint && (
          <div class="win-drop-hint" style={paneStyle(hint.box)} aria-hidden="true">
            <span>
              {t(hint.action !== "swap" ? "window.dropHere"
                : preview?.kind === "window" && isNotePane(preview.id) && isNotePane(hint.at) ? "panes.merge" : "window.dropSwap")}
            </span>
          </div>
        )}
        {preview?.kind === "window" && (
          <div class="win-drag-chip" style={{ left: preview.point.x + 12, top: preview.point.y + 12 }} aria-hidden="true">
            {labels[preview.id]}
          </div>
        )}
      </div>
      {preview?.kind === "bar" && <div class={`win-bar-preview win-bar-preview--${preview.edge}`} aria-hidden="true" />}
    </div>
  );
}
