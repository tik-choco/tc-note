import type { readMarkdownFolder } from "./readMarkdownFolder";

type ReadOptions = { mode: "read" };
type Directory = Parameters<typeof readMarkdownFolder>[0];

interface PickedDirectory extends Directory {
  queryPermission(options: ReadOptions): Promise<PermissionState>;
  requestPermission?(options: ReadOptions): Promise<PermissionState>;
}

type PickerHost = {
  showDirectoryPicker?(options: ReadOptions): Promise<PickedDirectory>;
};

export type MarkdownFolderPickResult =
  | { status: "selected"; handle: PickedDirectory }
  | { status: "cancelled" | "unsupported" | "denied" };

/** Safe to call after selection, including from a watch error handler. Never prompts. */
export async function checkMarkdownFolderPermission(handle: PickedDirectory): Promise<PermissionState> {
  return handle.queryPermission({ mode: "read" });
}

/** Call directly from a user gesture. Only this selection flow may prompt for access. */
export async function pickMarkdownFolder(): Promise<MarkdownFolderPickResult> {
  const host = globalThis as typeof globalThis & PickerHost;
  if (typeof host.showDirectoryPicker !== "function") return { status: "unsupported" };

  try {
    const handle = await host.showDirectoryPicker({ mode: "read" });
    if (typeof handle.queryPermission !== "function") return { status: "unsupported" };

    let permission = await checkMarkdownFolderPermission(handle);
    if (permission === "prompt") {
      if (typeof handle.requestPermission !== "function") return { status: "unsupported" };
      permission = await handle.requestPermission({ mode: "read" });
    }
    if (permission !== "granted") return { status: "denied" };
    return { status: "selected", handle };
  } catch (error) {
    if (error instanceof DOMException) {
      if (error.name === "AbortError") return { status: "cancelled" };
      if (error.name === "NotAllowedError" || error.name === "SecurityError") return { status: "denied" };
    }
    throw error;
  }
}
