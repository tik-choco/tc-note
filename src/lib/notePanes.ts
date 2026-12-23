// Which notes and files are open as tabs in each note pane.
import { isRecord } from "./localStore";
import { NOTE_PANE_IDS, type NotePaneId } from "./windowLayout";

/** A note id, or `file:<id>` for a file that is not a note. */
export type DocRef = string;
export interface PaneTabs {
  tabs: DocRef[];
  /** null = a new pane with nothing to restore. */
  active: DocRef | null;
}
export interface NotePanes {
  panes: Partial<Record<NotePaneId, PaneTabs>>;
  focused: NotePaneId;
}

export const NOTE_PANES_KEY = "tc-note:note-panes";
const EMPTY: PaneTabs = { tabs: [], active: null };

export function fileRef(id: string): DocRef {
  return `file:${id}`;
}

export function fileIdOf(ref: DocRef | null): string | null {
  return ref?.startsWith("file:") ? ref.slice(5) : null;
}

export function paneOf(state: NotePanes, ref: DocRef): NotePaneId | null {
  return NOTE_PANE_IDS.find(id => state.panes[id]?.tabs.includes(ref)) ?? null;
}

export function openPanes(state: NotePanes): NotePaneId[] {
  return NOTE_PANE_IDS.filter(id => state.panes[id]);
}

/** Shows `ref` in a pane: its own tab if it has one, a new tab when asked, and
 * otherwise in place of the active tab. */
export function showDoc(state: NotePanes, pane: NotePaneId, ref: DocRef, newTab: boolean): NotePanes {
  const current = state.panes[pane] ?? EMPTY;
  if (current.active === ref && current.tabs.includes(ref)) return state;
  let tabs = current.tabs;
  if (!tabs.includes(ref)) {
    const at = current.active === null ? -1 : tabs.indexOf(current.active);
    if (at < 0) tabs = [...tabs, ref];
    else tabs = newTab ? tabs.toSpliced(at + 1, 0, ref) : tabs.with(at, ref);
  }
  return { ...state, panes: { ...state.panes, [pane]: { tabs, active: ref } } };
}

export function removePane(state: NotePanes, pane: NotePaneId): NotePanes {
  const { [pane]: _removed, ...panes } = state.panes;
  const next = { ...state, panes };
  return state.focused === pane ? { ...next, focused: openPanes(next)[0] ?? "note" } : next;
}

/** Closes a tab. The neighbour takes over; a pane without tabs closes unless
 * it is the last one, which then starts afresh. */
export function closeTab(state: NotePanes, pane: NotePaneId, ref: DocRef): NotePanes {
  const current = state.panes[pane];
  const at = current?.tabs.indexOf(ref) ?? -1;
  if (!current || at < 0) return state;
  const tabs = current.tabs.toSpliced(at, 1);
  if (!tabs.length && openPanes(state).length > 1) return removePane(state, pane);
  const active = current.active === ref ? tabs[Math.min(at, tabs.length - 1)] ?? null : current.active;
  return { ...state, panes: { ...state.panes, [pane]: { tabs, active } } };
}

/** Moves (or opens) a tab into a pane before position `index`, and selects it. */
export function moveTab(state: NotePanes, ref: DocRef, to: NotePaneId, index = Infinity): NotePanes {
  const from = paneOf(state, ref);
  if (from === to) {
    const { tabs } = state.panes[to]!;
    const at = tabs.indexOf(ref);
    const rest = tabs.toSpliced(at, 1);
    const position = Math.min(index > at ? index - 1 : index, rest.length);
    return { focused: to, panes: { ...state.panes, [to]: { tabs: rest.toSpliced(position, 0, ref), active: ref } } };
  }
  const next = from ? closeTab(state, from, ref) : state;
  const { tabs } = next.panes[to] ?? EMPTY;
  return { focused: to, panes: { ...next.panes, [to]: { tabs: tabs.toSpliced(Math.min(index, tabs.length), 0, ref), active: ref } } };
}

export function mergePanes(state: NotePanes, from: NotePaneId, into: NotePaneId): NotePanes {
  const source = state.panes[from];
  const target = state.panes[into];
  if (!source || !target || from === into) return state;
  return {
    focused: into,
    panes: { ...removePane(state, from).panes, [into]: { tabs: [...target.tabs, ...source.tabs], active: source.active ?? target.active } },
  };
}

/** Drops tabs whose note or file is gone. The visible one is left to its pane. */
export function pruneTabs(state: NotePanes, exists: (ref: DocRef) => boolean): NotePanes {
  let changed = false;
  const panes = { ...state.panes };
  for (const id of openPanes(state)) {
    const pane = panes[id]!;
    const tabs = pane.tabs.filter(ref => ref === pane.active || exists(ref));
    if (tabs.length === pane.tabs.length) continue;
    panes[id] = { ...pane, tabs };
    changed = true;
  }
  return changed ? { ...state, panes } : state;
}

export function parseNotePanes(raw: unknown, exists: (ref: DocRef) => boolean): NotePanes {
  const state: NotePanes = { panes: {}, focused: "note" };
  if (isRecord(raw) && isRecord(raw.panes)) {
    const seen = new Set<string>();
    for (const id of NOTE_PANE_IDS) {
      const pane = raw.panes[id];
      if (!isRecord(pane) || !Array.isArray(pane.tabs)) continue;
      const tabs = pane.tabs.filter((ref): ref is string => {
        if (typeof ref !== "string" || seen.has(ref) || !exists(ref)) return false;
        seen.add(ref);
        return true;
      });
      const active = tabs.find(ref => ref === pane.active) ?? tabs[0] ?? null;
      if (tabs.length || id === "note") state.panes[id] = { tabs, active };
    }
    const focused = NOTE_PANE_IDS.find(id => id === raw.focused && state.panes[id]);
    state.focused = focused ?? openPanes(state)[0] ?? "note";
  }
  if (!openPanes(state).length) state.panes.note = EMPTY;
  return state;
}
