import { useMemo, useRef, useState } from "preact/hooks";
import {
  DEFAULT_LAYOUT,
  UNDERSTANDING_LAYOUT,
  hasWindow,
  insertWindow,
  loadWindowLayout,
  moveWindow,
  openWindow,
  removeWindow,
  saveWindowLayout,
  setRatio,
  swapWindows,
  type BarPosition,
  type NotePaneId,
  type WindowId,
  type WindowLayoutState,
  type WindowMove,
  type WindowSide,
} from "../lib/windowLayout";

type State = WindowLayoutState & {
  maximized: WindowId | null;
  /** The arrangement to return to while understanding mode is on. */
  before: WindowLayoutState["tree"] | undefined;
};

export function useWindowLayout() {
  const [state, setState] = useState<State>(() => ({ ...loadWindowLayout(), maximized: null, before: undefined }));
  const current = useRef(state);
  // The arrangement each window was closed from, so that closing and reopening
  // one puts everything back as long as nothing else has moved since.
  const closed = useRef(new Map<WindowId, { before: State["tree"]; after: State["tree"] }>());

  const actions = useMemo(() => {
    // A reload during understanding mode comes back to the usual arrangement.
    function save({ tree, bar, before }: State): void {
      saveWindowLayout({ tree: before === undefined ? tree : before, bar });
    }

    function update(next: State, persist = true): void {
      current.current = next;
      setState(next);
      if (persist) save(next);
    }

    function open(id: WindowId): void {
      const before = current.current;
      const last = closed.current.get(id);
      const tree = !hasWindow(before.tree, id) && last && last.after === before.tree ? last.before : openWindow(before.tree, id);
      if (tree !== before.tree) update({ ...before, tree, maximized: null });
      // Already open, but possibly hidden behind another maximized window.
      else if (before.maximized && before.maximized !== id) update({ ...before, maximized: null }, false);
    }

    function close(id: WindowId): void {
      const before = current.current;
      const tree = removeWindow(before.tree, id);
      if (tree !== before.tree) {
        closed.current.set(id, { before: before.tree, after: tree });
        update({ ...before, tree, maximized: before.maximized === id ? null : before.maximized });
      }
    }

    function updateTree(tree: State["tree"]): void {
      const before = current.current;
      if (tree !== before.tree) update({ ...before, tree });
    }

    return {
      isOpen: (id: WindowId) => hasWindow(current.current.tree, id),
      toggle(id: WindowId) {
        if (hasWindow(current.current.tree, id)) close(id);
        else open(id);
      },
      open,
      close,
      swap: (first: WindowId, second: WindowId) => updateTree(swapWindows(current.current.tree, first, second)),
      /** Puts a closed window on one side of an open one. */
      split: (at: WindowId, id: WindowId, side: WindowSide) => updateTree(insertWindow(current.current.tree, at, id, side)),
      setUnderstanding(pane: NotePaneId | null) {
        const state = current.current;
        if (pane) {
          // Another pane takes the paper's place; "note" itself stays closed meanwhile.
          const tree = pane === "note" ? UNDERSTANDING_LAYOUT
            : removeWindow(insertWindow(UNDERSTANDING_LAYOUT, "note", pane, "left"), "note");
          update({ ...state, tree, maximized: null, before: state.before === undefined ? state.tree : state.before });
        } else if (state.before !== undefined) {
          update({ ...state, tree: state.before, maximized: null, before: undefined });
        }
      },
      move: (id: WindowId, target: WindowMove) => updateTree(moveWindow(current.current.tree, id, target)),
      setRatio(path: string, ratio: number, persist = false) {
        const before = current.current;
        const tree = setRatio(before.tree, path, ratio);
        if (tree !== before.tree) update({ ...before, tree }, persist);
        else if (persist) save(before);
      },
      setBar(bar: BarPosition) {
        const before = current.current;
        if (bar !== before.bar) update({ ...before, bar });
      },
      toggleMaximize(id: WindowId) {
        const before = current.current;
        if (hasWindow(before.tree, id)) {
          update({ ...before, maximized: before.maximized === id ? null : id }, false);
        }
      },
      reset: () => update({ ...DEFAULT_LAYOUT, maximized: null, before: undefined }),
    };
  }, []);

  return { ...state, understanding: state.before !== undefined, ...actions };
}
