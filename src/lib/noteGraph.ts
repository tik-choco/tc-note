import { isTemplateNote, periodicKind } from "./dailyNotes";
import type { Folder, NoteMeta } from "./mistlib";
import { extractWikiLinks, indexBacklinks } from "./wikiLinks";

export interface NoteLink {
  from: string;
  to: string;
}

export function visibleGraphNotes(notes: readonly NoteMeta[], folders: readonly Folder[], activeId: string | null) {
  return notes.filter(note => note.id === activeId || (!periodicKind(note.id) && !isTemplateNote(note, folders)));
}

export function buildNoteLinks(notes: readonly NoteMeta[], bodies: ReadonlyMap<string, string>): NoteLink[] {
  const sources = Array.from(bodies, ([id, body]) => ({
    id, targets: extractWikiLinks(body).map(link => link.target),
  }));
  const seen = new Set<string>();
  const links: NoteLink[] = [];
  // Resolve against the full index before filtering hidden nodes.
  for (const [target, incoming] of indexBacklinks(notes, sources)) {
    for (const source of incoming) {
      const [from, to] = source < target ? [source, target] : [target, source];
      const key = JSON.stringify([from, to]);
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({ from, to });
    }
  }
  return links;
}

export function nearbyNoteIds(activeId: string, links: readonly NoteLink[], depth = 2): Set<string> {
  const adjacent = new Map<string, string[]>();
  for (const { from, to } of links) {
    for (const [id, neighbor] of [[from, to], [to, from]]) {
      const neighbors = adjacent.get(id);
      if (neighbors) neighbors.push(neighbor);
      else adjacent.set(id, [neighbor]);
    }
  }

  const seen = new Set([activeId]);
  let frontier = [activeId];
  for (let step = 0; step < depth && frontier.length; step += 1) {
    const next: string[] = [];
    for (const node of frontier) {
      for (const neighbor of adjacent.get(node) ?? []) {
        if (seen.has(neighbor)) continue;
        seen.add(neighbor);
        next.push(neighbor);
      }
    }
    frontier = next;
  }
  return seen;
}
