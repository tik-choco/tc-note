import { isTemplateNote } from "./dailyNotes";
import type { Folder, NoteMeta } from "./mistlib";

interface DocumentText {
  title: string;
  content: string;
}

export function similarCandidates(notes: readonly NoteMeta[], folders: readonly Folder[], noteId: string): NoteMeta[] {
  return notes.filter(note => note.id !== noteId && !isTemplateNote(note, folders));
}

export function normalizeSimilarText(markdown: string): string {
  return (markdown.normalize("NFKC").toLowerCase()
    .replace(/^[ \t]*(?:[`]{3,}|~{3,}).*$/gm, "")
    .replace(/^\s*(?:[-+*]|\d+[.)])\s+(?:\[[ x]\]\s+)?/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, label?: string) => label ?? target)
    .replace(/<[^>]+>/g, "")
    .replace(/[*_~`]/g, "")
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).join(" ");
}

function bigramCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of text.split(" ")) {
    const chars = Array.from(token);
    for (let i = 1; i < chars.length; i += 1) {
      const term = chars[i - 1] + chars[i];
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
  }
  return counts;
}

export function rankSimilarNotes<T extends DocumentText & { id: string; updatedAt: number }>(
  source: DocumentText, candidates: readonly T[],
): { note: T; score: number }[] {
  const sourceBody = normalizeSimilarText(source.content);
  const query = bigramCounts(`${normalizeSimilarText(source.title)} ${sourceBody}`);
  const documents = candidates.map(note => {
    const body = normalizeSimilarText(note.content);
    return {
      note,
      counts: bigramCounts(`${normalizeSimilarText(note.title)} ${body}`),
      identical: (sourceBody !== "" && body === sourceBody) ||
        (source.content.trim() !== "" && source.content === note.content),
    };
  });

  const frequency = new Map<string, number>();
  for (const counts of [query, ...documents.map(document => document.counts)]) {
    for (const term of counts.keys()) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  }
  function weight(term: string, count: number): number {
    const idf = 1 + Math.log((documents.length + 2) / (1 + frequency.get(term)!));
    return (1 + Math.log(count)) * idf;
  }
  const queryWeights = new Map(Array.from(query, ([term, count]) => [term, weight(term, count)]));
  let queryNormSquared = 0;
  for (const value of queryWeights.values()) queryNormSquared += value * value;

  return documents.map(({ note, counts, identical }) => {
    if (identical) return { note, score: 1 };
    let normSquared = 0;
    let dot = 0;
    for (const [term, count] of counts) {
      const value = weight(term, count);
      normSquared += value * value;
      dot += value * (queryWeights.get(term) ?? 0);
    }
    const score = queryNormSquared && normSquared ? Math.min(1, dot / Math.sqrt(queryNormSquared * normSquared)) : 0;
    return { note, score };
  }).filter(result => result.score >= 0.08)
    .sort((a, b) => b.score - a.score || b.note.updatedAt - a.note.updatedAt || a.note.id.localeCompare(b.note.id))
    .slice(0, 10);
}
