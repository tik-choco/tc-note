import { afterEach, describe, expect, it, vi } from "vitest";
import { blockDates, carryDates, dateTone, shortDate } from "../blockDates";

afterEach(() => {
  vi.useRealTimers();
});

describe("blockDates", () => {
  it("follows moved blocks and stops when a block changes or disappears", () => {
    expect(blockDates(["C", "B", "A", "new"], [
      { at: 30, blocks: ["A", "B", "C"] },
      { at: 20, blocks: ["C", "edited B", "A"] },
      { at: 10, blocks: ["B", "A"] },
    ])).toEqual([20, 30, 10, 30]);
  });

  it("matches duplicates by occurrence and ignores earlier gaps", () => {
    expect(blockDates(["x", "y", "x", "x"], [
      { at: 40, blocks: ["x", "x", "y"] },
      { at: 30, blocks: ["x", "y"] },
      { at: 20, blocks: ["x", "x", "x", "y"] },
    ])).toEqual([20, 20, 40, 40]);
  });

  it("uses the current time when there is no saved version", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100);
    expect(blockDates(["new"], [])).toEqual([100]);
    expect(blockDates([], [])).toEqual([]);
  });
});

describe("carryDates", () => {
  it("keeps the dates of untouched blocks through edits, insertions and moves", () => {
    expect(carryDates(["A", "B", "C"], [1, 2, 3], ["A", "B!", "C"], 9)).toEqual([1, 9, 3]);
    expect(carryDates(["A", "B", "C"], [1, 2, 3], ["C", "", "A", "B"], 9)).toEqual([3, 9, 1, 2]);
    expect(carryDates(["x", "x"], [1, 2], ["x", "x", "x"], 9)).toEqual([1, 2, 9]);
  });
});

describe("block date labels", () => {
  const now = new Date(2026, 11, 23, 18).getTime();

  it("uses the local calendar day for today", () => {
    const at = new Date(2026, 11, 23, 1).getTime();
    expect(dateTone(at, now)).toBe("today");
    expect(shortDate(at, now, "ja")).toBeNull();
    expect(dateTone(new Date(2026, 11, 22, 23, 59).getTime(), now)).toBe("recent");
  });

  it("includes the seven-day boundary and formats other days in the UI locale", () => {
    const cutoff = now - 7 * 24 * 60 * 60 * 1000;
    expect(dateTone(cutoff, now)).toBe("recent");
    expect(dateTone(cutoff - 1, now)).toBe("older");
    const at = new Date(2026, 11, 18).getTime();
    expect(shortDate(at, now, "ja")).toBe("12/18");
    expect(shortDate(at, now, "fr")).toBe("18/12");
  });
});
