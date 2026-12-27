import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import { initialMarkdownFolderState, markdownFolderReducer } from "../lib/markdownFolderState";
import { pickMarkdownFolder, type MarkdownFolderPickResult } from "../lib/pickMarkdownFolder";
import { watchMarkdownFolder } from "../lib/watchMarkdownFolder";

const SCAN_INTERVAL_MS = 2000;
// A single failure is usually a file that changed while it was being read.
const FAILURES_BEFORE_ERROR = 2;

type Handle = Extract<MarkdownFolderPickResult, { status: "selected" }>["handle"];
export type MarkdownFolder = ReturnType<typeof useMarkdownFolder>;

/** A folder on this computer, shown as it is on disk. Nothing is copied into the notes or written back. */
export function useMarkdownFolder() {
  const [state, dispatch] = useReducer(markdownFolderReducer, initialMarkdownFolderState);
  const [handle, setHandle] = useState<Handle | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<"denied" | "failed" | "unreadable" | null>(null);
  const picking = useRef(false);

  useEffect(() => {
    if (!handle) return;
    let failures = 0;
    return watchMarkdownFolder(handle, {
      intervalMs: SCAN_INTERVAL_MS,
      onUpdate(files, diff) {
        dispatch({ type: "update", files, diff });
        setLoading(false);
      },
      onScanned() {
        failures = 0;
        setProblem(current => current === "unreadable" ? null : current);
      },
      onError(error) {
        dispatch({ type: "error", error });
        failures += 1;
        if (failures === FAILURES_BEFORE_ERROR) {
          console.warn("Could not read the Markdown folder", error);
          setProblem("unreadable");
        }
      },
    });
  }, [handle]);

  /** Call directly from a click: the browser only opens its picker for one. */
  async function pick() {
    if (picking.current) return;
    picking.current = true;
    try {
      const result = await pickMarkdownFolder();
      if (result.status === "selected") {
        setProblem(null);
        setLoading(true);
        setHandle(result.handle);
      } else if (result.status !== "cancelled") {
        setProblem(result.status === "denied" ? "denied" : "failed");
      }
    } catch (error) {
      console.warn("Could not open the Markdown folder", error);
      setProblem("failed");
    } finally {
      picking.current = false;
    }
  }

  function close() {
    setHandle(null);
    setLoading(false);
    setProblem(null);
    dispatch({ type: "update", files: [], diff: null });
  }

  return {
    ...state,
    name: handle?.name ?? null,
    loading,
    problem,
    supported: "showDirectoryPicker" in globalThis,
    pick,
    close,
    select: (path: string) => dispatch({ type: "select", path }),
  };
}
