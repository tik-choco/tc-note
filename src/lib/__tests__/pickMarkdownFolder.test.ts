import { afterEach, describe, expect, it, vi } from "vitest";
import { checkMarkdownFolderPermission, pickMarkdownFolder } from "../pickMarkdownFolder";
import { watchMarkdownFolder } from "../watchMarkdownFolder";

function setup(permission: PermissionState = "granted") {
  const handle = {
    kind: "directory" as const,
    name: "dummy",
    queryPermission: vi.fn(async () => permission),
    requestPermission: vi.fn(async (): Promise<PermissionState> => "granted"),
    async *values() {
      if (permission !== "granted") throw new DOMException("dummy", "NotAllowedError");
      yield { kind: "file" as const, name: "dummy.md", getFile: async () => new Blob(["dummy"]) };
    },
  };
  const picker = vi.fn(async () => handle);
  vi.stubGlobal("showDirectoryPicker", picker);
  return { handle, picker, revoke() { permission = "prompt"; } };
}

describe("pickMarkdownFolder", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("passes the selected handle to the watcher and detects lost access without prompting", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { handle, picker, revoke } = setup();
    const result = await pickMarkdownFolder();
    if (result.status !== "selected") throw new Error(result.status);
    expect(result.handle).toBe(handle);
    expect(picker).toHaveBeenCalledExactlyOnceWith({ mode: "read" });
    expect(handle.queryPermission).toHaveBeenCalledExactlyOnceWith({ mode: "read" });

    const onUpdate = vi.fn();
    const onError = vi.fn();
    const stop = watchMarkdownFolder(result.handle, { intervalMs: 1000, onUpdate, onError });
    try {
      await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledExactlyOnceWith([
        expect.objectContaining({ path: "dummy.md", content: "dummy" }),
      ], null), { interval: 1 });
      revoke();
      await vi.advanceTimersByTimeAsync(1000);
      expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "NotAllowedError" }));
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(await checkMarkdownFolderPermission(result.handle)).toBe("prompt");
      expect(handle.queryPermission).toHaveBeenLastCalledWith({ mode: "read" });
      expect(handle.requestPermission).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it("reports missing picker or permission APIs", async () => {
    vi.stubGlobal("showDirectoryPicker", undefined);
    expect(await pickMarkdownFolder()).toEqual({ status: "unsupported" });
    vi.stubGlobal("showDirectoryPicker", async () => ({}));
    expect(await pickMarkdownFolder()).toEqual({ status: "unsupported" });
  });

  it.each([
    ["AbortError", "cancelled"],
    ["NotAllowedError", "denied"],
    ["SecurityError", "denied"],
  ])("handles %s from the picker", async (name, status) => {
    setup().picker.mockRejectedValueOnce(new DOMException("dummy", name));
    expect(await pickMarkdownFolder()).toEqual({ status });
  });

  it("does not retry denied access", async () => {
    const { handle } = setup("denied");
    expect(await pickMarkdownFolder()).toEqual({ status: "denied" });
    expect(handle.requestPermission).not.toHaveBeenCalled();
  });

  it.each(["granted", "denied", "prompt"] as const)("requests only read access when prompted (%s)", async state => {
    const { handle } = setup("prompt");
    handle.requestPermission.mockResolvedValueOnce(state);
    const result = await pickMarkdownFolder();
    expect(handle.requestPermission).toHaveBeenCalledExactlyOnceWith({ mode: "read" });
    expect(result).toEqual(state === "granted" ? { status: "selected", handle } : { status: "denied" });
  });

  it("propagates unexpected failures", async () => {
    const failure = new Error("dummy");
    setup().picker.mockRejectedValueOnce(failure);
    await expect(pickMarkdownFolder()).rejects.toBe(failure);
  });
});
