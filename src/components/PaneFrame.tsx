import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import type { DocRef } from "../lib/notePanes";
import type { WindowSide } from "../lib/windowLayout";
import { Icon } from "./Icon";
import "../styles/panes.css";

/** Drag type for a note or file reference, shared by tabs and the file tree. */
const DOC_REF_TYPE = "text/tc-doc-ref";
const EDGE = 0.22;
/** Below this many pixels the margins around the text go to the text. */
const TIGHT_WIDTH = 380;

export interface PaneTab { ref: DocRef; label: string; icon?: string }
type Zone = WindowSide | "center";

function zoneAt(event: DragEvent, box: DOMRect): Zone {
  const u = (event.clientX - box.left) / box.width;
  const v = (event.clientY - box.top) / box.height;
  const distances: [Zone, number][] = [["left", u], ["right", 1 - u], ["top", v], ["bottom", 1 - v]];
  const [zone, distance] = distances.reduce((best, next) => (next[1] < best[1] ? next : best));
  return distance < EDGE ? zone : "center";
}

/** A note pane's tab strip and drop areas around whatever the pane shows. */
export function PaneFrame(props: {
  tabs: PaneTab[];
  active: DocRef | null;
  /** Off on narrow screens, which show a single note. */
  enabled: boolean;
  onFocus: () => void;
  onSelect: (ref: DocRef) => void;
  onCloseTab: (ref: DocRef) => void;
  onDropDoc: (ref: DocRef, target: { side: WindowSide } | { index?: number }) => void;
  children: ComponentChildren;
}) {
  const { tabs, active, enabled } = props;
  const t = useT();
  const bodyRef = useRef<HTMLDivElement>(null);
  // Measured here because a CSS container would capture the fixed popovers inside.
  const [tight, setTight] = useState(false);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !enabled) return;
    const observer = new ResizeObserver(() => setTight(body.clientWidth < TIGHT_WIDTH));
    observer.observe(body);
    return () => observer.disconnect();
  }, [enabled]);
  const [zone, setZone] = useState<Zone | null>(null);
  const [insertAt, setInsertAt] = useState<number | null>(null);

  function reset(): void {
    setZone(null);
    setInsertAt(null);
  }
  // Escape and drops elsewhere end the drag without a leave event here.
  useEffect(() => {
    window.addEventListener("dragend", reset);
    window.addEventListener("drop", reset);
    return () => {
      window.removeEventListener("dragend", reset);
      window.removeEventListener("drop", reset);
    };
  }, []);

  function accepts(event: DragEvent): boolean {
    return enabled && !!event.dataTransfer?.types.includes(DOC_REF_TYPE);
  }

  function dropped(event: DragEvent): DocRef | undefined {
    event.preventDefault();
    event.stopPropagation();
    reset();
    return event.dataTransfer?.getData(DOC_REF_TYPE) || undefined;
  }

  function stripIndex(event: JSX.TargetedDragEvent<HTMLElement>): number {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-tab]"));
    const at = items.findIndex(item => {
      const box = item.getBoundingClientRect();
      return event.clientX < box.left + box.width / 2;
    });
    return at < 0 ? items.length : at;
  }

  function onTabKey(event: KeyboardEvent, index: number): void {
    if (event.key === "Delete") {
      event.preventDefault();
      props.onCloseTab(tabs[index].ref);
    }
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const next = tabs[index + step];
    if (!step || !next) return;
    event.preventDefault();
    const strip = (event.currentTarget as HTMLElement).closest("[role=tablist]");
    strip?.querySelectorAll<HTMLElement>("[role=tab]")[index + step]?.focus();
    props.onSelect(next.ref);
  }

  return (
    <div class={enabled && tight ? "pane-frame pane-frame--tight" : "pane-frame"} onPointerDownCapture={props.onFocus} onFocusCapture={props.onFocus}>
      {enabled && tabs.length > 1 && (
        <div
          class="pane-tabs"
          role="tablist"
          aria-label={t("panes.tabs")}
          onDragOver={event => {
            if (!accepts(event)) return;
            event.preventDefault();
            setInsertAt(stripIndex(event));
          }}
          onDragLeave={() => setInsertAt(null)}
          onDrop={event => {
            if (!accepts(event)) return;
            const index = stripIndex(event);
            const ref = dropped(event);
            if (ref) props.onDropDoc(ref, { index });
          }}
        >
          {tabs.map((tab, index) => (
            <div
              key={tab.ref}
              data-tab
              class={`pane-tab${tab.ref === active ? " pane-tab--active" : ""}${insertAt === index ? " pane-tab--before" : ""}${insertAt === tabs.length && index === tabs.length - 1 ? " pane-tab--after" : ""}`}
              draggable
              onDragStart={event => {
                event.dataTransfer?.setData(DOC_REF_TYPE, tab.ref);
                if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
              }}
              onAuxClick={event => {
                if (event.button !== 1) return;
                event.preventDefault();
                props.onCloseTab(tab.ref);
              }}
              // Otherwise a middle press starts autoscroll.
              onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
            >
              <button
                type="button"
                role="tab"
                class="pane-tab-label"
                aria-selected={tab.ref === active}
                tabIndex={tab.ref === active ? 0 : -1}
                title={tab.label}
                onClick={() => props.onSelect(tab.ref)}
                onKeyDown={event => onTabKey(event, index)}
              >
                {tab.icon && <span aria-hidden="true">{tab.icon}</span>}
                <span class="pane-tab-name">{tab.label}</span>
              </button>
              <button
                type="button"
                class="pane-tab-close"
                tabIndex={-1}
                title={t("panes.closeTab")}
                aria-label={t("panes.closeTab")}
                onClick={() => props.onCloseTab(tab.ref)}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div
        ref={bodyRef}
        class="pane-body"
        // Captured, so the blocks underneath do not take the drop.
        onDragOverCapture={event => {
          if (!accepts(event)) return;
          event.preventDefault();
          event.stopPropagation();
          setZone(zoneAt(event, event.currentTarget.getBoundingClientRect()));
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setZone(null);
        }}
        onDropCapture={event => {
          if (!accepts(event)) return;
          const target = zoneAt(event, event.currentTarget.getBoundingClientRect());
          const ref = dropped(event);
          if (ref) props.onDropDoc(ref, target === "center" ? {} : { side: target });
        }}
      >
        {props.children}
        {zone && (
          <div class={`pane-drop pane-drop--${zone}`} aria-hidden="true">
            <span>{t(zone === "center" ? "panes.merge" : "panes.split")}</span>
          </div>
        )}
      </div>
    </div>
  );
}
