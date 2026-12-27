export const NOTE_PANE_IDS = ["note", "note2", "note3", "note4"] as const;
export type NotePaneId = typeof NOTE_PANE_IDS[number];
/** Windows the menu bar can open. The other note panes come from splitting tabs. */
export const MENU_WINDOW_IDS = ["files", "pcfolder", "calendar", "note", "ai", "similar", "graph", "history", "review"] as const;
export const WINDOW_IDS = [...MENU_WINDOW_IDS, "note2", "note3", "note4"] as const;
export type WindowId = typeof WINDOW_IDS[number];

export function isNotePane(id: WindowId): id is NotePaneId {
  return NOTE_PANE_IDS.some(pane => pane === id);
}
export type BarPosition = "top" | "bottom" | "left" | "right";
export type WindowSide = "left" | "right" | "top" | "bottom";
export type WindowDirection = "left" | "right" | "up" | "down";

type Split = { dir: "row" | "col"; ratio: number; a: LayoutNode; b: LayoutNode };
export type LayoutNode = { id: WindowId } | Split;

export type Box = { x: number; y: number; w: number; h: number };
export type Sash = { path: string; dir: Split["dir"]; box: Box; ratio: number };
export type WindowMove = { at: WindowId; action: "swap" | WindowSide; box?: Box };
export type DropTarget = WindowMove & { box: Box };
export type WindowLayoutState = { tree: LayoutNode | null; bar: BarPosition };

const FILES_RATIO = 0.18;
const NOTE_RATIO = 0.695;
const REVIEW_RATIO = 0.62;
const FILES_HEIGHT = 0.64;
const NOTE_HEIGHT = 0.66;
export const MIN_SPLIT_RATIO = 0.1;
export const MAX_SPLIT_RATIO = 0.9;
export const WINDOW_LAYOUT_KEY = "tc-note:window-layout";

export const DEFAULT_LAYOUT: WindowLayoutState = {
  tree: {
    dir: "row", ratio: FILES_RATIO,
    a: { dir: "col", ratio: FILES_HEIGHT, a: { id: "files" }, b: { id: "calendar" } },
    b: {
      dir: "row", ratio: NOTE_RATIO,
      a: {
        dir: "col", ratio: NOTE_HEIGHT, a: { id: "note" },
        b: { dir: "row", ratio: 0.5, a: { id: "similar" }, b: { id: "graph" } },
      },
      b: { dir: "col", ratio: REVIEW_RATIO, a: { id: "review" }, b: { id: "ai" } },
    },
  },
  bar: "top",
};

/** Files, paper and its understanding tree side by side. */
export const UNDERSTANDING_LAYOUT: LayoutNode = {
  dir: "row", ratio: FILES_RATIO, a: { id: "files" },
  b: { dir: "row", ratio: 0.55, a: { id: "note" }, b: { id: "ai" } },
};

function clampRatio(ratio: number): number {
  return Number.isFinite(ratio) ? Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio)) : 0.5;
}

export function hasWindow(tree: LayoutNode | null, id: WindowId): boolean {
  if (!tree) return false;
  return "id" in tree ? tree.id === id : hasWindow(tree.a, id) || hasWindow(tree.b, id);
}

export function removeWindow(tree: LayoutNode | null, id: WindowId): LayoutNode | null {
  if (!tree) return null;
  if ("id" in tree) return tree.id === id ? null : tree;
  const a = removeWindow(tree.a, id);
  const b = removeWindow(tree.b, id);
  if (!a || !b) return a ?? b;
  return a === tree.a && b === tree.b ? tree : { ...tree, a, b };
}

function mapLeaves(tree: LayoutNode, map: (leaf: { id: WindowId }) => LayoutNode): LayoutNode {
  if ("id" in tree) return map(tree);
  const a = mapLeaves(tree.a, map);
  const b = mapLeaves(tree.b, map);
  return a === tree.a && b === tree.b ? tree : { ...tree, a, b };
}

export function swapWindows(tree: LayoutNode | null, first: WindowId, second: WindowId): LayoutNode | null {
  if (!tree || first === second || !hasWindow(tree, first) || !hasWindow(tree, second)) return tree;
  return mapLeaves(tree, leaf => {
    if (leaf.id === first) return { id: second };
    if (leaf.id === second) return { id: first };
    return leaf;
  });
}

function splitAt(tree: LayoutNode, at: WindowId, id: WindowId, side: WindowSide, ratio: number): LayoutNode {
  const dir = side === "left" || side === "right" ? "row" : "col";
  const first = side === "left" || side === "top";
  return mapLeaves(tree, leaf => leaf.id !== at ? leaf : {
    dir, ratio, a: first ? { id } : leaf, b: first ? leaf : { id },
  });
}

export function insertWindow(tree: LayoutNode | null, at: WindowId, id: WindowId, side: WindowSide): LayoutNode | null {
  if (!tree || hasWindow(tree, id)) return tree;
  return splitAt(tree, at, id, side, 0.5);
}

export function setRatio(tree: LayoutNode | null, path: string, ratio: number): LayoutNode | null {
  function update(node: LayoutNode, depth: number): LayoutNode {
    if ("id" in node) return node;
    if (depth === path.length) {
      const next = clampRatio(ratio);
      return next === node.ratio ? node : { ...node, ratio: next };
    }
    const step = path[depth];
    if (step !== "a" && step !== "b") return node;
    const child = update(node[step], depth + 1);
    return child === node[step] ? node : { ...node, [step]: child };
  }
  return tree && update(tree, 0);
}

export function computeLayout(tree: LayoutNode | null): {
  panes: Partial<Record<WindowId, Box>>;
  sashes: Sash[];
} {
  const panes: Partial<Record<WindowId, Box>> = {};
  const sashes: Sash[] = [];

  function visit(node: LayoutNode, box: Box, path: string): void {
    if ("id" in node) {
      panes[node.id] = box;
      return;
    }
    const { dir, ratio, a, b } = node;
    // The sash box spans its parent split so resizing can use its full length.
    sashes.push({ path, dir, box, ratio });
    if (dir === "row") {
      const w = box.w * ratio;
      visit(a, { ...box, w }, path + "a");
      visit(b, { ...box, x: box.x + w, w: box.w - w }, path + "b");
    } else {
      const h = box.h * ratio;
      visit(a, { ...box, h }, path + "a");
      visit(b, { ...box, y: box.y + h, h: box.h - h }, path + "b");
    }
  }

  if (tree) visit(tree, { x: 0, y: 0, w: 1, h: 1 }, "");
  return { panes, sashes };
}

export function snapRatio(ratio: number, tolerance: number): number {
  let closest = ratio;
  let distance = Infinity;
  for (const snap of [1 / 3, 1 / 2, 2 / 3]) {
    const delta = Math.abs(ratio - snap);
    if (delta <= tolerance + Number.EPSILON && delta < distance) {
      closest = snap;
      distance = delta;
    }
  }
  return closest;
}

export function neighborWindow(tree: LayoutNode | null, id: WindowId, direction: WindowDirection): WindowId | null {
  const { panes } = computeLayout(tree);
  const from = panes[id];
  if (!from) return null;
  const horizontal = direction === "left" || direction === "right";
  const forward = direction === "right" || direction === "down";
  const [axis, length, cross, breadth] = horizontal
    ? ["x", "w", "y", "h"] as const
    : ["y", "h", "x", "w"] as const;
  const epsilon = 1e-9;
  let best: WindowId | null = null;
  let bestDistance = Infinity;
  let bestOffset = Infinity;
  for (const candidate of WINDOW_IDS) {
    const to = panes[candidate];
    if (!to || candidate === id) continue;
    const gap = forward
      ? to[axis] - (from[axis] + from[length])
      : from[axis] - (to[axis] + to[length]);
    if (gap < -epsilon) continue;
    const crossGap = Math.max(from[cross] - (to[cross] + to[breadth]), to[cross] - (from[cross] + from[breadth]));
    if (crossGap >= -epsilon) continue;
    const distance = Math.max(0, gap);
    const offset = Math.abs(from[cross] + from[breadth] / 2 - (to[cross] + to[breadth] / 2));
    if (distance < bestDistance - epsilon || (Math.abs(distance - bestDistance) <= epsilon && offset < bestOffset - epsilon)) {
      best = candidate;
      bestDistance = distance;
      bestOffset = offset;
    }
  }
  return best;
}

export function dropTarget(tree: LayoutNode | null, dragged: WindowId, fx: number, fy: number): DropTarget | null {
  if (!Number.isFinite(fx) || !Number.isFinite(fy) || fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
  const { panes } = computeLayout(tree);
  for (const at of WINDOW_IDS) {
    const box = panes[at];
    if (!box) continue;
    const { x, y, w, h } = box;
    if (fx < x || fy < y || (fx >= x + w && x + w < 1) || (fy >= y + h && y + h < 1)) continue;
    if (at === dragged) return null;
    const u = (fx - x) / w;
    const v = (fy - y) / h;
    if (u >= 0.25 && u <= 0.75 && v >= 0.25 && v <= 0.75) return { at, action: "swap", box };
    const nearest = Math.min(u, 1 - u, v, 1 - v);
    if (nearest === u) return { at, action: "left", box: { ...box, w: w / 2 } };
    if (nearest === 1 - u) return { at, action: "right", box: { ...box, x: x + w / 2, w: w / 2 } };
    if (nearest === v) return { at, action: "top", box: { ...box, h: h / 2 } };
    return { at, action: "bottom", box: { ...box, y: y + h / 2, h: h / 2 } };
  }
  return null;
}

export function moveWindow(tree: LayoutNode | null, id: WindowId, target: WindowMove): LayoutNode | null {
  const { at, action } = target;
  if (!tree || id === at || !hasWindow(tree, id) || !hasWindow(tree, at)) return tree;
  if (action === "swap") return swapWindows(tree, id, at);
  return insertWindow(removeWindow(tree, id), at, id, action);
}

export function openWindow(tree: LayoutNode | null, id: WindowId): LayoutNode {
  const leaf = { id };
  if (!tree) return leaf;
  if (hasWindow(tree, id)) return tree;
  if (id === "files") return { dir: "row", ratio: FILES_RATIO, a: leaf, b: tree };
  if (id === "note") {
    if ("id" in tree && tree.id === "files") return { dir: "row", ratio: FILES_RATIO, a: tree, b: leaf };
    if ("dir" in tree && tree.dir === "row" && "id" in tree.a && tree.a.id === "files") {
      return { ...tree, b: { dir: "row", ratio: NOTE_RATIO, a: leaf, b: tree.b } };
    }
    // Elsewhere the note, being the main window, needs room: beside the files
    // only when that column is wide, otherwise out of the largest window.
    const { panes } = computeLayout(tree);
    const open = WINDOW_IDS.filter(other => panes[other]);
    if (open.includes("files")) {
      if (panes.files!.w >= 0.4) return splitAt(tree, "files", id, "right", 0.5);
      const area = (other: WindowId) => panes[other]!.w * panes[other]!.h;
      const largest = open.reduce((best, other) => (area(other) > area(best) ? other : best));
      return splitAt(tree, largest, id, "left", NOTE_RATIO);
    }
    return { dir: "row", ratio: NOTE_RATIO, a: leaf, b: tree };
  }
  if (id === "pcfolder") {
    // It shows text of its own, so it gets half of the reading area.
    const pane = NOTE_PANE_IDS.find(note => hasWindow(tree, note));
    if (pane) return splitAt(tree, pane, id, "right", 0.5);
  }
  if (id === "calendar" && hasWindow(tree, "files")) return splitAt(tree, "files", id, "bottom", FILES_HEIGHT);
  if (id === "calendar") return { dir: "row", ratio: FILES_RATIO, a: leaf, b: tree };
  if (id === "similar" || id === "graph") {
    const other = id === "graph" ? "similar" : "graph";
    if (hasWindow(tree, other)) return splitAt(tree, other, id, id === "graph" ? "right" : "left", 0.5);
    const above = NOTE_PANE_IDS.find(pane => hasWindow(tree, pane));
    if (above) return splitAt(tree, above, id, "bottom", NOTE_HEIGHT);
  } else if (id === "history") {
    // Under the taller of the two side panels, so neither gets too low to use.
    const { ai, review } = computeLayout(tree).panes;
    if (ai || review) return splitAt(tree, (review?.h ?? 0) > (ai?.h ?? 0) ? "review" : "ai", id, "bottom", 0.5);
  } else {
    const other = id === "review" ? "ai" : "review";
    if (hasWindow(tree, other)) return splitAt(tree, other, id, id === "review" ? "top" : "bottom", REVIEW_RATIO);
  }
  return { dir: "row", ratio: 0.75, a: tree, b: leaf };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isWindowId(value: unknown): value is WindowId {
  return WINDOW_IDS.some(id => id === value);
}

export function parseWindowLayout(raw: string | null): WindowLayoutState {
  if (raw === null) return DEFAULT_LAYOUT;
  const seen = new Set<WindowId>();
  function parseNode(value: unknown, depth: number): LayoutNode | null {
    if (depth > 16) throw new Error("Window layout is too deep");
    if (!isRecord(value)) return null;
    if ("id" in value) {
      if (!isWindowId(value.id) || seen.has(value.id)) return null;
      seen.add(value.id);
      return { id: value.id };
    }
    if (value.dir !== "row" && value.dir !== "col") return null;
    const a = parseNode(value.a, depth + 1);
    const b = parseNode(value.b, depth + 1);
    if (!a || !b) return a ?? b;
    const ratio = typeof value.ratio === "number" ? clampRatio(value.ratio) : 0.5;
    return { dir: value.dir, ratio, a, b };
  }

  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) return DEFAULT_LAYOUT;
    const { bar, tree } = value;
    if (bar !== "top" && bar !== "bottom" && bar !== "left" && bar !== "right") return DEFAULT_LAYOUT;
    if (tree === null) return { tree, bar };
    const parsed = parseNode(tree, 0);
    return parsed ? { tree: parsed, bar } : DEFAULT_LAYOUT;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function loadWindowLayout(): WindowLayoutState {
  try {
    return parseWindowLayout(localStorage.getItem(WINDOW_LAYOUT_KEY));
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function saveWindowLayout({ tree, bar }: WindowLayoutState): void {
  try {
    localStorage.setItem(WINDOW_LAYOUT_KEY, JSON.stringify({ tree, bar }));
  } catch {
    // The layout still works when storage is unavailable.
  }
}
