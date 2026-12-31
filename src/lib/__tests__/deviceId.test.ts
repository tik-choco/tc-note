import { memoryStorage } from "@tik-choco/mistvault/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A tab of its own: fresh modules and sessionStorage, but the browser's localStorage.
async function openTab() {
  vi.resetModules();
  vi.stubGlobal("sessionStorage", memoryStorage());
  const { currentDeviceId } = await import("../deviceId");
  const { currentNodeId } = await import("../mistNode");
  const { dailyNoteId, weeklyNoteId } = await import("../dailyNotes");
  return { currentDeviceId, currentNodeId, dailyNoteId, weeklyNoteId };
}

beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); });
afterEach(() => vi.unstubAllGlobals());

describe("periodic note ids and the network node id", () => {
  const date = new Date(2026, 11, 31);
  const saved = "0b0e7c1e-0000-4000-8000-000000000001";

  it("keeps the daily and weekly ids of a browser that used the old connection code", async () => {
    localStorage.setItem("tc-note:node-id", saved);
    for (let tab = 0; tab < 2; tab++) {
      const { currentNodeId, dailyNoteId, weeklyNoteId } = await openTab();
      const wire = currentNodeId();
      // The literal ids that the code before mistseed made from this node id.
      expect(dailyNoteId(date)).toBe(`daily-${saved}-2026-12-31`);
      expect(weeklyNoteId(date)).toBe(`weekly-${saved}-2026-W53`);
      expect(wire).not.toBe(saved);
      expect(localStorage.getItem("tc-note:node-id")).toBe(saved);
    }
  });

  it("gives a new browser one permanent id and every tab its own node id", async () => {
    const a = await openTab();
    const first = a.dailyNoteId(date), firstNode = a.currentNodeId();
    const b = await openTab();
    expect(b.dailyNoteId(date)).toBe(first);
    expect(b.currentDeviceId()).toBe(localStorage.getItem("tc-note:node-id"));
    expect(b.currentNodeId()).not.toBe(firstNode);
  });
});
