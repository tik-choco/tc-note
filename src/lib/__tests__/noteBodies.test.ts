import { beforeEach, describe, expect, it, vi } from "vitest";
import { listNotes, loadNote, type NoteMeta } from "../mistlib";
import { readNoteBodies } from "../noteBodies";

vi.mock("../mistlib", () => ({ listNotes: vi.fn(), loadNote: vi.fn() }));

function note(id: string, cid: string): NoteMeta {
  return { id, cid, title: id, folderId: null, updatedAt: 0, favorite: false, preview: "" };
}

beforeEach(() => vi.resetAllMocks());

describe("shared note body cache", () => {
  it("reuses a pending body by CID across different consumers", async () => {
    const first = note("a", "shared");
    const second = note("b", "shared");
    vi.mocked(listNotes).mockReturnValue([first, second]);
    vi.mocked(loadNote).mockResolvedValue("same text");
    const signal = new AbortController().signal;
    const [a, b] = await Promise.all([readNoteBodies([first], signal), readNoteBodies([second], signal)]);
    expect(a.get("a")).toBe("same text");
    expect(b.get("b")).toBe("same text");
    expect(loadNote).toHaveBeenCalledTimes(1);
  });

  it("does not cache new content under a stale CID and retries failed reads", async () => {
    const stale = note("a", "stale");
    const latest = note("a", "latest");
    vi.mocked(listNotes).mockReturnValue([latest]);
    vi.mocked(loadNote).mockRejectedValueOnce(new Error("temporarily unavailable")).mockResolvedValue("new text");
    const signal = new AbortController().signal;
    expect((await readNoteBodies([stale], signal)).size).toBe(0);
    expect(loadNote).not.toHaveBeenCalled();
    expect((await readNoteBodies([latest], signal)).size).toBe(0);
    expect((await readNoteBodies([latest], signal)).get("a")).toBe("new text");
  });

  it("discards an in-flight result and skips remaining notes after cancellation", async () => {
    const notes = [note("a", "aborted-a"), note("b", "aborted-b")];
    vi.mocked(listNotes).mockReturnValue(notes);
    let finish!: (body: string) => void;
    vi.mocked(loadNote).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const controller = new AbortController();
    const reading = readNoteBodies(notes, controller.signal);
    controller.abort();
    finish("obsolete");
    expect((await reading).size).toBe(0);
    expect(loadNote).toHaveBeenCalledTimes(1);
  });
});
