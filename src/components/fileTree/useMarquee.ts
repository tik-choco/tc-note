import type { RefObject } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

/** How long a row must be held before dragging it selects instead of moves it. */
const HOLD_MS = 400;
const SLOP = 4;
const EDGE = 28;

export interface MarqueeBox { left: number; top: number; width: number; height: number }

interface MarqueeHandlers {
  /** `additive` keeps the current selection (Ctrl, Cmd or Shift held). */
  onStart(additive: boolean): void;
  /** The vertical extent of the box, in viewport coordinates. */
  onSpan(top: number, bottom: number): void;
  onEnd(cancelled: boolean): void;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/** Rubber-band selection with the mouse. On empty space it starts right away;
 * on a draggable row it takes over from the native drag after a short hold.
 * The box is in the scroller's content coordinates, so it survives scrolling. */
export function useMarquee(scrollerRef: RefObject<HTMLElement>, handlers: MarqueeHandlers) {
  const [box, setBox] = useState<MarqueeBox | null>(null);
  const latest = useRef(handlers);
  latest.current = handlers;
  const session = useRef<{ takeDrag(event: DragEvent): boolean; stop(): void } | null>(null);

  useEffect(() => () => session.current?.stop(), []);

  function press(event: PointerEvent, onRow: boolean) {
    session.current?.stop();
    const scroller = scrollerRef.current;
    if (!scroller || event.pointerType !== "mouse" || event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("button, input, label")) return;
    const bounds = scroller.getBoundingClientRect();
    // The scrollbar reports presses on the scroller itself.
    if (event.clientX >= bounds.left + scroller.clientLeft + scroller.clientWidth) return;

    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    const { pointerId } = event;
    // Not event.timeStamp: a dragstart carries that of the press.
    const pressedAt = performance.now();
    const start = { x: event.clientX, y: event.clientY };
    let pointer = start;
    let active = false;
    let frame = 0;

    const toContent = ({ x, y }: { x: number; y: number }) => {
      const rect = scroller.getBoundingClientRect();
      return {
        x: clamp(x - rect.left - scroller.clientLeft, 0, scroller.clientWidth) + scroller.scrollLeft,
        y: clamp(y - rect.top - scroller.clientTop, 0, scroller.clientHeight) + scroller.scrollTop,
      };
    };
    const from = toContent(start);

    function update() {
      const to = toContent(pointer);
      const top = Math.min(from.y, to.y);
      const height = Math.abs(from.y - to.y);
      setBox({ left: Math.min(from.x, to.x), top, width: Math.abs(from.x - to.x), height });
      const origin = scroller!.getBoundingClientRect().top + scroller!.clientTop - scroller!.scrollTop;
      latest.current.onSpan(origin + top, origin + top + height);
    }

    function autoScroll() {
      const rect = scroller!.getBoundingClientRect();
      const over = Math.min(0, pointer.y - rect.top - EDGE) + Math.max(0, pointer.y - rect.bottom + EDGE);
      const before = scroller!.scrollTop;
      if (over) scroller!.scrollTop += clamp(over / 3, -14, 14);
      if (scroller!.scrollTop !== before) update();
      frame = requestAnimationFrame(autoScroll);
    }

    function activate() {
      active = true;
      latest.current.onStart(additive);
      update();
      frame = requestAnimationFrame(autoScroll);
    }

    function finish(cancelled: boolean) {
      session.current = null;
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("contextmenu", onCancel, true);
      window.removeEventListener("blur", onCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      if (!active) return;
      setBox(null);
      latest.current.onEnd(cancelled);
    }

    function onMove(move: PointerEvent) {
      if (move.pointerId !== pointerId) return;
      pointer = { x: move.clientX, y: move.clientY };
      if (active) update();
      else if (!onRow && Math.hypot(pointer.x - start.x, pointer.y - start.y) > SLOP) activate();
    }

    function onUp(up: PointerEvent) {
      if (up.pointerId !== pointerId) return;
      if (active) suppressClick();
      finish(false);
    }

    function onCancel() {
      finish(true);
    }

    function onKeyDown(key: KeyboardEvent) {
      if (!active || key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      suppressClickAfterRelease();
      finish(true);
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("contextmenu", onCancel, true);
    window.addEventListener("blur", onCancel);
    window.addEventListener("keydown", onKeyDown, true);

    session.current = {
      takeDrag(drag) {
        if (!active && performance.now() - pressedAt < HOLD_MS) return false;
        drag.preventDefault();
        if (!active) activate();
        return true;
      },
      stop: () => finish(true),
    };
  }

  /** Call from a row's dragstart: true when the drag became a selection. */
  const takeDrag = (event: DragEvent) => session.current?.takeDrag(event) ?? false;

  return { box, press, takeDrag };
}

/** The release that ends a selection must not also open the row under it. */
function suppressClick() {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", swallow, true);
  window.setTimeout(() => window.removeEventListener("click", swallow, true));
}

function suppressClickAfterRelease() {
  window.addEventListener("pointerup", suppressClick, { once: true, capture: true });
}
