export function normalizeForMatch(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\[page \d+\]/g, "").replace(/-\s*\n\s*/g, "").replace(/[\s\p{P}\p{S}]+/gu, "");
}

/** Keep the scorer's OCR tolerance when computing the evidence factor. */
export function verifyQuote(quote: string, normalizedSource: string): boolean {
  const q = normalizeForMatch(quote);
  if (q.length < 8) return false;
  if (normalizedSource.includes(q)) return true;
  const size = 12;
  const chunks: string[] = [];
  for (let i = 0; i + size <= q.length; i += size) chunks.push(q.slice(i, i + size));
  if (chunks.length < 2) return false;
  return chunks.filter(chunk => normalizedSource.includes(chunk)).length / chunks.length >= 0.7;
}

/** Require a continuous match before offering navigation or accepting an answer's citation. */
export function containsQuote(quote: string, normalizedSource: string): boolean {
  const q = normalizeForMatch(quote);
  return q.length > 0 && normalizedSource.includes(q);
}

export function normalizeReviewSource(text: string, kind: "note" | "pdf") {
  const pages = new Map<number, string>();
  if (kind === "pdf") {
    const chunks = text.split(/^\[Page (\d+)\][\t ]*\r?$/gm);
    for (let i = 1; i < chunks.length; i += 2) {
      pages.set(Number(chunks[i]), normalizeForMatch(chunks[i + 1]));
    }
  }
  return { text: normalizeForMatch(text), pages };
}
