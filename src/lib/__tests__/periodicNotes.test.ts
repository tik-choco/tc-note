import { memoryStorage } from "@tik-choco/mistvault/testing";
import { storage_add } from "@tik-choco/mistlib-web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveAppSettings } from "../appSettings";
import { dailyNoteId, templateSettings, weeklyNoteId } from "../dailyNotes";
import { deleteNote, listFolders, listNotes, loadNote, saveNote } from "../mistlib";
import { getNoteIcon, setNoteIcon } from "../noteIcons";
import { fillPeriodicTemplate, openPeriodic, openTemplate } from "../periodicNotes";

const blobs = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("@tik-choco/mistlib-web", () => ({
  storage_add: vi.fn(async (_name: string, bytes: Uint8Array) => {
    const cid = `blob-${blobs.size}`;
    blobs.set(cid, bytes.slice());
    return cid;
  }),
  storage_get: async (cid: string) => blobs.get(cid)!,
}));
vi.mock("../mistNode", () => ({ ensureMistNode: async () => {} }));
vi.mock("../deviceId", () => ({ currentDeviceId: () => "self" }));

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.clearAllMocks();
  blobs.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("periodic templates", () => {
  const date = new Date(2026, 11, 23, 23, 30);

  it("expands all four placeholders using local dates and an inclusive Monday–Sunday range", () => {
    const body = "{{date}} {{week}} {{range}} {{title}}\n{{date}} {{unknown}}";
    expect(fillPeriodicTemplate(body, "daily", date)).toBe(
      "2026-12-23 W52 12/21–12/27 2026-12-23\n2026-12-23 {{unknown}}",
    );
    expect(fillPeriodicTemplate(body, "weekly", new Date(2027, 0, 1))).toBe(
      "2027-01-01 W53 12/28–1/3 2026-W53\n2027-01-01 {{unknown}}",
    );
  });

  it("creates one translated folder, reuses templates and replaces a deleted template", async () => {
    saveAppSettings({ theme: "light", language: "es" });
    const [daily, weekly, sameDaily] = await Promise.all([openTemplate("daily"), openTemplate("weekly"), openTemplate("daily")]);
    const [folder] = listFolders();
    expect(listFolders()).toHaveLength(1);
    expect(folder.name).toBe("Plantillas");
    expect(templateSettings.get()).toEqual({ folderId: folder.id, daily, weekly });
    expect(sameDaily).toBe(daily);
    expect(await loadNote(daily)).toContain("{{week}}\n\n## Notas");
    expect(await loadNote(weekly)).toContain("{{range}}");
    expect(getNoteIcon(daily)).toBe("📅");
    expect(getNoteIcon(weekly)).toBe("🗓️");
    expect(listNotes().every(note => note.folderId === folder.id)).toBe(true);
    deleteNote(daily);
    const restored = await openTemplate("daily");
    expect(restored).not.toBe(daily);
    expect(templateSettings.get().daily).toBe(restored);
    expect(listFolders()).toHaveLength(1);
  });

  it("opens the legacy daily ID as an empty note without a template", async () => {
    const id = await openPeriodic("daily", date);
    expect(id).toBe("daily-self-2026-12-23");
    expect(listNotes()[0]).toMatchObject({ id, title: "2026-12-23", cid: null, folderId: null });
    expect(vi.mocked(storage_add)).not.toHaveBeenCalled();
  });

  it("applies a template and icon once even when multiple clicks open the same week", async () => {
    const template = await openTemplate("weekly");
    await saveNote(template, "Custom", "# {{title}}\n\n{{range}}");
    setNoteIcon(template, "🔬");
    const changed = vi.fn();
    const inputs = [date, new Date(2026, 11, 21), new Date(2026, 11, 27)];
    vi.mocked(storage_add).mockClear();
    const ids = await Promise.all(inputs.map(day => openPeriodic("weekly", day, { onChanged: changed })));
    expect(ids).toEqual(Array(3).fill(weeklyNoteId(date)));
    expect(listNotes().find(note => note.id === ids[0])?.title).toBe("2026-W52");
    expect(await loadNote(ids[0])).toBe("# 2026-W52\n\n12/21–12/27");
    expect(getNoteIcon(ids[0])).toBe("🔬");
    expect(storage_add).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1);

    await saveNote(ids[0], "Edited", "already written");
    expect(await openPeriodic("weekly", date)).toBe(ids[0]);
    expect(await loadNote(ids[0])).toBe("already written");
  });

  it("creates an empty index entry when the saved template contains only whitespace", async () => {
    const template = await openTemplate("daily");
    await saveNote(template, "Custom", " \n\t");
    const id = await openPeriodic("daily", date);
    expect(listNotes().find(note => note.id === id)?.cid).toBeNull();
  });

  it("keeps an edit made while a templated note is being stored", async () => {
    await openTemplate("daily");
    let finishWrite!: (cid: string) => void;
    let startWrite!: () => void;
    const started = new Promise<void>(resolve => { startWrite = resolve; });
    const held = new Promise<string>(resolve => { finishWrite = resolve; });
    vi.mocked(storage_add).mockImplementationOnce(() => {
      startWrite();
      return held;
    });
    const opening = openPeriodic("daily", date);
    await started;
    const id = dailyNoteId(date);
    await saveNote(id, "My edits", "keep me");
    finishWrite("templated");
    expect(await opening).toBe(id);
    expect(await loadNote(id)).toBe("keep me");
  });

  it("retries template creation after a storage failure without leaving an empty note behind", async () => {
    await openTemplate("daily");
    vi.mocked(storage_add).mockRejectedValueOnce(new Error("storage unavailable"));
    await expect(openPeriodic("daily", date)).rejects.toThrow("storage unavailable");
    expect(listNotes().some(note => note.id === dailyNoteId(date))).toBe(false);
    const id = await openPeriodic("daily", date);
    expect(await loadNote(id)).toContain("W52");
  });
});
