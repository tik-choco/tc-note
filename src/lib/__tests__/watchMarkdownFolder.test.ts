import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchMarkdownFolder } from "../watchMarkdownFolder";

function file(name: string, content: string) {
  return { kind: "file" as const, name, getFile: async () => new Blob([content]) };
}

function start(...files: ReturnType<typeof file>[]) {
  const values = vi.fn(async function* () { yield* files; });
  const root = {
    kind: "directory" as const, name: "root",
    async *values() { yield { kind: "directory" as const, name: "sub", values }; },
  };
  const onUpdate = vi.fn();
  const onError = vi.fn();
  const onScanned = vi.fn();
  const stop = watchMarkdownFolder(root, { intervalMs: 1000, onUpdate, onError, onScanned });
  return { files, values, onUpdate, onError, onScanned, stop };
}

// Web Crypto completes outside the fake clock. The next timeout marks scan completion.
async function settled() {
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1), { interval: 1 });
}

async function nextScan() {
  await vi.advanceTimersByTimeAsync(1000);
  await settled();
}

describe("watchMarkdownFolder", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("reports the initial listing, then only changes since the last successful scan", async () => {
    const { files, values, onUpdate, onError, onScanned } = start(file("a.md", "dummy"));
    await settled();
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ path: "sub/a.md", content: "dummy" }),
    ], null);
    await nextScan();
    expect(values).toHaveBeenCalledTimes(2);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onScanned).toHaveBeenCalledTimes(2);

    const empty = { added: [], edited: [], deleted: [], renamed: [] };
    files.push(file("b.md", "dummy new"));
    await nextScan();
    expect(onUpdate).toHaveBeenLastCalledWith(expect.any(Array), { ...empty, added: ["sub/b.md"] });
    files[1] = file("b.md", "dummy edit");
    await nextScan();
    expect(onUpdate).toHaveBeenLastCalledWith(expect.arrayContaining([
      expect.objectContaining({ path: "sub/b.md", content: "dummy edit" }),
    ]), { ...empty, edited: ["sub/b.md"] });
    files[1].name = "c.md";
    await nextScan();
    expect(onUpdate).toHaveBeenLastCalledWith(expect.any(Array), {
      ...empty, renamed: [{ from: "sub/b.md", to: "sub/c.md" }],
    });
    files.pop();
    await nextScan();
    expect(onUpdate).toHaveBeenLastCalledWith(expect.any(Array), { ...empty, deleted: ["sub/c.md"] });
    expect(onUpdate).toHaveBeenCalledTimes(5);
    expect(onError).not.toHaveBeenCalled();
  });

  it("retries the initial scan and keeps the baseline through partial read failures", async () => {
    const note = file("a.md", "dummy");
    const failure = new Error("dummy failure");
    const read = vi.spyOn(note, "getFile").mockRejectedValueOnce(failure);
    const { files, onError, onUpdate } = start(note);
    await settled();
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(onUpdate).not.toHaveBeenCalled();
    await nextScan();
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith(expect.any(Array), null);

    files.unshift(file("b.md", "dummy new"));
    read.mockRejectedValueOnce(failure);
    await nextScan();
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    note.name = "c.md";
    await nextScan();
    expect(onUpdate).toHaveBeenLastCalledWith(expect.any(Array), {
      added: ["sub/b.md"], edited: [], deleted: [], renamed: [{ from: "sub/a.md", to: "sub/c.md" }],
    });
  });

  it("does not overlap slow scans and cancels the pending timeout on stop", async () => {
    let release!: (blob: Blob) => void;
    const pending = new Promise<Blob>(resolve => { release = resolve; });
    const { values, stop } = start({ ...file("a.md", ""), getFile: () => pending });
    await vi.advanceTimersByTimeAsync(5000);
    expect(values).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    release(new Blob(["dummy"]));
    await settled();
    await nextScan();
    expect(values).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(values).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])("discards in-flight results after stop (failure=%s)", async failure => {
    const { values, stop, onUpdate, onError } = start(file("a.md", "dummy"));
    await settled();
    values.mockImplementationOnce(async function* () {
      stop();
      if (failure) throw new Error("dummy failure");
      yield* [];
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(values).toHaveBeenCalledTimes(2);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
