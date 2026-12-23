import { describe, expect, it } from "vitest";
import { calendarMonth, calendarWeeks } from "../calendar";
import { dateKey, weekKey } from "../dailyNotes";

describe("calendar dates", () => {
  it("starts weeks on Monday and assigns cross-year days to their ISO week-year", () => {
    const weeks = calendarWeeks(new Date(2027, 0, 12));
    expect(weeks.map(({ year, week }) => [year, week])).toEqual([
      [2026, 53], [2027, 1], [2027, 2], [2027, 3], [2027, 4],
    ]);
    expect(weeks[0].days.map(dateKey)).toEqual([
      "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03",
    ]);
    expect(weekKey(weeks[0].days[6])).toBe("2026-W53");
  });

  it("moves between months from a month-end without skipping shorter months", () => {
    expect(dateKey(calendarMonth(new Date(2027, 0, 31, 23), 1))).toBe("2027-02-01");
    expect(dateKey(calendarMonth(new Date(2027, 0, 31), -1))).toBe("2026-12-01");
  });

  it("adds a full week at both ends of the compact calendar through leap day", () => {
    const month = new Date(2024, 1, 29);
    const grid = calendarWeeks(month);
    const compact = calendarWeeks(month, 1);
    expect(compact.slice(1, -1)).toEqual(grid);
    expect(dateKey(compact[0].days[0])).toBe("2024-01-22");
    expect(dateKey(compact.at(-1)!.days[6])).toBe("2024-03-10");
    expect(grid.flatMap(week => week.days.map(dateKey))).toContain("2024-02-29");
  });

  it("enumerates seven successive local dates across a daylight-saving weekend", () => {
    const weeks = calendarWeeks(new Date(2026, 2, 8));
    expect(weeks.find(week => week.week === 10)?.days.map(dateKey)).toEqual([
      "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06", "2026-03-07", "2026-03-08",
    ]);
    expect(weeks.find(week => week.week === 11)?.days.map(dateKey)[0]).toBe("2026-03-09");
  });
});
