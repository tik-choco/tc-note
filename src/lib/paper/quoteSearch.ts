interface QuoteSpan { start: number; end: number }

const ignored = /([\p{L}\p{M}])[-\u2010][^\S\r\n]*\r?\n\s*(?=[\p{L}\p{M}])|[\s\u00ad\u200b]+/gu;

function compact(text: string, keepHyphen: boolean): string {
  const normalized = text.normalize("NFKC");
  return normalized.replace(ignored, (_, letter?: string) =>
    letter ? letter + (keepHyphen ? "-" : "") : "");
}

export function normalizeQuote(text: string): string {
  return compact(text, false);
}

export function findQuotePage(pages: ReadonlyMap<number, string>, quote: string, preferred: number | null): number | null {
  const needles = new Set([normalizeQuote(quote), compact(quote, true)]);
  if (!normalizeQuote(quote)) return null;

  const matches = (text: string) => {
    const joined = normalizeQuote(text);
    const hyphenated = compact(text, true);
    return Array.from(needles).some(needle => joined.includes(needle) || hyphenated.includes(needle));
  };
  const preferredText = preferred === null ? undefined : pages.get(preferred);
  if (preferredText && matches(preferredText)) return preferred;
  for (const page of [...pages.keys()].sort((a, b) => a - b)) {
    if (page !== preferred && matches(pages.get(page)!)) return page;
  }
  return null;
}

/** Map the normalized match back to offsets in the original PDF text. */
export function findQuoteSpan(text: string, quote: string): QuoteSpan | null {
  const needle = normalizeQuote(quote);
  if (!needle) return null;
  const variants = [false, true].flatMap(keepHyphen => {
    const haystack = compact(text, keepHyphen);
    return [...new Set([needle, compact(quote, true)])].map(value => ({
      keepHyphen, start: haystack.indexOf(value), length: value.length,
    }));
  });
  const match = variants.find(candidate => candidate.start >= 0);
  if (!match) return null;

  // PDF ligatures and full-width text can expand or shrink during NFKC.
  const sourceOffsets: QuoteSpan[] = [];
  const segments = new Intl.Segmenter().segment(text);
  for (const { segment, index } of segments) {
    const end = index + segment.length;
    for (let i = 0; i < segment.normalize("NFKC").length; i++) {
      sourceOffsets.push({ start: index, end });
    }
  }

  let source = 0;
  let offset = 0;
  let start: number | undefined;
  const end = match.start + match.length;
  const normalized = text.normalize("NFKC");
  for (const skipped of normalized.matchAll(ignored)) {
    const boundary = skipped.index + (skipped[1]?.length ?? 0);
    if (start === undefined && match.start < offset + boundary - source) {
      start = sourceOffsets[source + match.start - offset]?.start;
    }
    if (end <= offset + boundary - source) {
      const last = sourceOffsets[source + end - offset - 1];
      return start !== undefined && last ? { start, end: last.end } : null;
    }
    offset += boundary - source;
    if (match.keepHyphen && skipped[1]) {
      if (start === undefined && match.start === offset) start = sourceOffsets[boundary]?.start;
      if (++offset === end) {
        const last = sourceOffsets[boundary];
        return start !== undefined && last ? { start, end: last.end } : null;
      }
    }
    source = skipped.index + skipped[0].length;
  }
  start ??= sourceOffsets[source + match.start - offset]?.start;
  const last = sourceOffsets[source + end - offset - 1];
  return start !== undefined && last ? { start, end: last.end } : null;
}
