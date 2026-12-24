type BlockVersion = { at: number; blocks: string[] };

export function blockDates(current: string[], versions: BlockVersion[]): number[] {
  const newest = versions[0]?.at ?? Date.now();
  const dates = current.map(() => newest);
  const surviving = new Map<string, number[]>();
  current.forEach((block, index) => {
    const indices = surviving.get(block);
    if (indices) indices.push(index);
    else surviving.set(block, [index]);
  });

  for (const { at, blocks } of versions) {
    if (!surviving.size) break;
    const counts = new Map<string, number>();
    for (const block of blocks) {
      if (surviving.has(block)) counts.set(block, (counts.get(block) ?? 0) + 1);
    }
    for (const [block, indices] of surviving) {
      // Once an occurrence disappears, an older copy cannot extend its lifetime.
      indices.length = Math.min(indices.length, counts.get(block) ?? 0);
      if (!indices.length) surviving.delete(block);
      for (const index of indices) dates[index] = at;
    }
  }
  return dates;
}

/** Dates to show right after an edit: untouched blocks keep theirs, changed ones are from `now`. */
export function carryDates(blocks: string[], dates: number[], next: string[], now: number): number[] {
  const known = new Map<string, number[]>();
  blocks.forEach((block, index) => {
    const found = known.get(block);
    if (found) found.push(dates[index]);
    else known.set(block, [dates[index]]);
  });
  return next.map((block) => known.get(block)?.shift() ?? now);
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function dateTone(at: number, now: number): "today" | "recent" | "older" {
  if (new Date(at).setHours(0, 0, 0, 0) === new Date(now).setHours(0, 0, 0, 0)) return "today";
  return now - at <= 7 * DAY_MS ? "recent" : "older";
}

const shortFormats = new Map<string, Intl.DateTimeFormat>();

export function shortDate(at: number, now: number, lang: string): string | null {
  if (dateTone(at, now) === "today") return null;
  let format = shortFormats.get(lang);
  if (!format) {
    format = new Intl.DateTimeFormat(lang, { month: "numeric", day: "numeric" });
    shortFormats.set(lang, format);
  }
  return format.format(at);
}
