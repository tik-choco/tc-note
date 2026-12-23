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

function hashId(id: string, seed: number): number {
  let hash = seed;
  for (let i = 0; i < id.length; i += 1) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) / 2 ** 32;
}

interface Point {
  x: number;
  y: number;
}

export function layoutNoteGraph(ids: readonly string[], links: readonly NoteLink[]): Map<string, Point> {
  const ordered = [...ids].sort();
  const count = ordered.length;
  if (count <= 1) return new Map(ordered.map(id => [id, { x: 0, y: 0 }]));

  const spread = 38 * Math.sqrt(count);
  const offsets = new Map(ordered.map((id, index) => [id, index]));
  const points = ordered.map(id => {
    const angle = 2 * Math.PI * hashId(id, 2166136261);
    const radius = spread * Math.sqrt(hashId(id, 3421674724));
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  });
  const edges = links.flatMap(({ from, to }) => {
    const a = offsets.get(from);
    const b = offsets.get(to);
    return a === undefined || b === undefined ? [] : [{ a, b }];
  }).sort((first, second) => first.a - second.a || first.b - second.b);
  const fx = new Float64Array(count);
  const fy = new Float64Array(count);
  const iterations = Math.min(80, Math.max(3, Math.floor(12_000 / count)));

  for (let step = 0; step < iterations; step += 1) {
    fx.fill(0);
    fy.fill(0);
    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        const dx = points[i].x - points[j].x || 0.001;
        const dy = points[i].y - points[j].y;
        const squared = dx * dx + dy * dy + 24;
        const force = 6000 / (squared * Math.sqrt(squared));
        fx[i] += dx * force;
        fy[i] += dy * force;
        fx[j] -= dx * force;
        fy[j] -= dy * force;
      }
    }
    for (const { a, b } of edges) {
      const dx = points[b].x - points[a].x;
      const dy = points[b].y - points[a].y;
      const distance = Math.hypot(dx, dy) || 1;
      const force = 0.08 * (distance - 100) / distance;
      fx[a] += dx * force;
      fy[a] += dy * force;
      fx[b] -= dx * force;
      fy[b] -= dy * force;
    }
    const limit = 3 + 15 * (1 - step / iterations);
    for (let i = 0; i < count; i += 1) {
      const point = points[i];
      point.x += Math.max(-limit, Math.min(limit, fx[i] - point.x * 0.035));
      point.y += Math.max(-limit, Math.min(limit, fy[i] - point.y * 0.035));
    }
  }
  return new Map(ordered.map((id, index) => [id, points[index]]));
}
