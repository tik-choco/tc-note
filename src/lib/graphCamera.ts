import type { GraphNode } from "./graphSimulation";

/** Maps graph coordinates to pixels measured from the center of the view. */
export interface Camera {
  x: number;
  y: number;
  scale: number;
}

export interface ViewSize {
  width: number;
  height: number;
}

export const maxScale = 4;
const maxFitScale = 1.15;

export function zoomAt(camera: Camera, factor: number, x: number, y: number, minScale: number): Camera {
  const scale = Math.max(minScale, Math.min(maxScale, camera.scale * factor));
  const ratio = scale / camera.scale;
  return { x: x + (camera.x - x) * ratio, y: y + (camera.y - y) * ratio, scale };
}

export function fitCamera(nodes: readonly Pick<GraphNode, "x" | "y">[], { width, height }: ViewSize): Camera {
  if (nodes.length === 0) return { x: 0, y: 0, scale: 1 };
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const { x, y } of nodes) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  // Leaves room for the labels under and beside the outermost nodes.
  const marginX = Math.min(width * 0.35, 96);
  const marginY = Math.min(height * 0.35, 64);
  const scale = Math.min(maxFitScale,
    (width - marginX) / Math.max(1, right - left),
    (height - marginY) / Math.max(1, bottom - top));
  return { x: -(left + right) / 2 * scale, y: -(top + bottom) / 2 * scale - 6, scale };
}

/** Share of the remaining distance to cover in `dt` ms, independent of the refresh rate. */
export function easing(dt: number, timeConstant: number): number {
  return 1 - Math.exp(-dt / timeConstant);
}

/** Every component moves by the same share, which keeps the point under the pointer still. */
export function easeCamera(from: Camera, to: Camera, share: number): Camera {
  const next = {
    x: from.x + (to.x - from.x) * share,
    y: from.y + (to.y - from.y) * share,
    scale: from.scale + (to.scale - from.scale) * share,
  };
  const settled = Math.abs(next.x - to.x) < 0.05 && Math.abs(next.y - to.y) < 0.05 &&
    Math.abs(next.scale / to.scale - 1) < 0.0002;
  return settled ? to : next;
}
