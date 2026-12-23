import { useMemo, useRef, useState } from "preact/hooks";
import {
  DEFAULT_LAYOUT,
  hasWindow,
  loadWindowLayout,
  moveWindow,
  openWindow,
  removeWindow,
  saveWindowLayout,
  setRatio,
  swapWindows,
  type BarPosition,
  type WindowId,
  type WindowLayoutState,
  type WindowMove,
} from "../lib/windowLayout";

type State = WindowLayoutState & { maximized: WindowId | null };

export function useWindowLayout() {
  const [state, setState] = useState<State>(() => ({ ...loadWindowLayout(), maximized: null }));
  const current = useRef(state);
  // The arrangement each window was closed from, so that closing and reopening
  // one puts everything back as long as nothing else has moved since.
  const closed = useRef(new Map<WindowId, { before: State["tree"]; after: State["tree"] }>());

  const actions = useMemo(() => {
    function update(next: State, persist = true): void {
      current.current = next;
      setState(next);
      if (persist) saveWindowLayout(next);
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
      move: (id: WindowId, target: WindowMove) => updateTree(moveWindow(current.current.tree, id, target)),
      setRatio(path: string, ratio: number, persist = false) {
        const before = current.current;
        const tree = setRatio(before.tree, path, ratio);
        if (tree !== before.tree) update({ ...before, tree }, persist);
        else if (persist) saveWindowLayout(before);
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
      reset: () => update({ ...DEFAULT_LAYOUT, maximized: null }),
    };
  }, []);

  return { ...state, ...actions };
}
