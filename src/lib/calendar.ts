import { isoWeek } from "./dailyNotes";

export function addCalendarDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

export function startOfCalendarWeek(date: Date): Date {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return addCalendarDays(start, -((start.getDay() + 6) % 7));
}

export function calendarMonth(date: Date, offset = 0): Date {
  const month = new Date(date);
  month.setHours(0, 0, 0, 0);
  month.setMonth(month.getMonth() + offset, 1);
  return month;
}

export function calendarWeeks(month: Date, extraWeeks = 0) {
  const first = startOfCalendarWeek(calendarMonth(month));
  const last = startOfCalendarWeek(addCalendarDays(calendarMonth(month, 1), -1));
  const weeks = [];
  const end = addCalendarDays(last, extraWeeks * 7);
  for (let start = addCalendarDays(first, -extraWeeks * 7); start <= end; start = addCalendarDays(start, 7)) {
    weeks.push({
      ...isoWeek(start),
      days: Array.from({ length: 7 }, (_, day) => addCalendarDays(start, day)),
    });
  }
  return weeks;
}
