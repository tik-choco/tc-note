import { easeCamera, easing, fitCamera, maxScale, zoomAt, type Camera } from "../../lib/graphCamera";
import type { NoteLink } from "../../lib/noteGraph";
import { GraphSimulation, nodeInDirection, type GraphNode, type Point } from "../../lib/graphSimulation";

export interface GraphNoteLabel {
  title: string;
  icon?: string;
}

export interface GraphViewCallbacks {
  onOpen(id: string, options: { newTab: boolean }): void;
  onZoomLimits(limits: { min: boolean; max: boolean }): void;
}

interface Appearance {
  /** 0 to 1, growing in when the note first appears. */
  shown: number;
  /** Drops when another note is in focus. */
  light: number;
  /** Accent strength of the note and its links. */
  glow: number;
  label: number;
  labelWanted: boolean;
}

interface Palette {
  accent: string;
  node: string;
  surface: string;
  text: string;
  font: string;
}

const stepMs = 1000 / 60;
const labelIntervalMs = 120;
const maxLabelLetters = 18;
const dimmed = 0.16;
const reducedMotion = "(prefers-reduced-motion: reduce)";

function approach(from: number, to: number, share: number): number {
  const next = from + (to - from) * share;
  return Math.abs(next - to) < 0.01 ? to : next;
}

/** Draws the graph and handles its pointer input outside the component's render cycle. */
export class GraphView {
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: GraphViewCallbacks;
  private readonly context: CanvasRenderingContext2D;
  private readonly simulation: GraphSimulation;
  private readonly appearances = new Map<string, Appearance>();
  private readonly labelWidths = new Map<string, number>();
  private readonly listeners = new AbortController();
  private readonly resizeObserver: ResizeObserver;
  private readonly themeObserver: MutationObserver;
  private readonly motion = matchMedia(reducedMotion);
  private labels: ReadonlyMap<string, GraphNoteLabel> = new Map();
  private palette!: Palette;

  private width = 0;
  private height = 0;
  private camera: Camera = { x: 0, y: 0, scale: 1 };
  private target: Camera = this.camera;
  /** While set, the view keeps the whole graph in sight as it moves. */
  private following = true;
  private placed = false;
  private limits = { min: false, max: false };

  private activeId: string | null = null;
  private hoveredId: string | null = null;
  private keyboardId: string | null = null;

  private readonly pointers = new Map<number, Point>();
  private press?: { pointer: number; start: Point; node?: GraphNode; grabX: number; grabY: number };
  private dragging?: GraphNode;
  private moved = false;
  private glide = { x: 0, y: 0 };
  private lastPanAt = 0;

  private frame = 0;
  private lastFrameAt = 0;
  private stepDebt = 0;
  private labelsAt = 0;
  private labelsStale = true;

  constructor(canvas: HTMLCanvasElement, remembered: Map<string, Point>, callbacks: GraphViewCallbacks) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.context = canvas.getContext("2d")!;
    this.simulation = new GraphSimulation(remembered);
    this.readPalette();

    this.resizeObserver = new ResizeObserver(([entry]) => {
      this.width = entry.contentRect.width;
      this.height = entry.contentRect.height;
      this.labelsStale = true;
      // Assigning a canvas size clears it, so repaint before the browser does.
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.draw(performance.now());
    });
    this.resizeObserver.observe(canvas);

    const onTheme = () => {
      this.readPalette();
      this.wake();
    };
    this.themeObserver = new MutationObserver(onTheme);
    this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });

    const { signal } = this.listeners;
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", onTheme, { signal });
    this.motion.addEventListener("change", () => {
      if (this.motion.matches) this.simulation.settle();
      this.wake();
    }, { signal });
    document.fonts?.addEventListener("loadingdone", () => {
      this.labelWidths.clear();
      this.labelsStale = true;
      this.wake();
    }, { signal });

    canvas.addEventListener("wheel", this.onWheel, { passive: false, signal });
    canvas.addEventListener("pointerdown", this.onPointerDown, { signal });
    canvas.addEventListener("pointermove", this.onPointerMove, { signal });
    canvas.addEventListener("pointerup", this.onPointerEnd, { signal });
    canvas.addEventListener("pointercancel", this.onPointerEnd, { signal });
    canvas.addEventListener("lostpointercapture", this.onPointerEnd, { signal });
    canvas.addEventListener("pointerleave", () => this.hover(null), { signal });
    canvas.addEventListener("click", this.onClick, { signal });
    canvas.addEventListener("auxclick", this.onClick, { signal });
    canvas.addEventListener("mousedown", event => { if (event.button === 1) event.preventDefault(); }, { signal });
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.simulation.remember();
    this.listeners.abort();
    this.resizeObserver.disconnect();
    this.themeObserver.disconnect();
  }

  setGraph(labels: ReadonlyMap<string, GraphNoteLabel>, links: readonly NoteLink[]): void {
    this.labels = labels;
    this.labelsStale = true;
    if (this.simulation.update([...labels.keys()], links)) {
      if (this.dragging && this.simulation.node(this.dragging.id) !== this.dragging) this.dropNode();
      if (this.press?.node && this.simulation.node(this.press.node.id) !== this.press.node) this.press = undefined;
      for (const id of this.appearances.keys()) if (!this.simulation.node(id)) this.appearances.delete(id);
      if (this.hoveredId !== null && !this.simulation.node(this.hoveredId)) this.hover(null);
      // Untangle most of a new graph before its first frame; the rest unfolds on screen.
      if (this.motion.matches) this.simulation.settle();
      else this.simulation.settle(0.35, 30);
    }
    this.wake();
  }

  setActive(id: string | null): void {
    this.activeId = id;
    this.labelsStale = true;
    this.wake();
  }

  /** Marks the note reached by keyboard and brings it into view. */
  setKeyboardFocus(id: string | null): void {
    this.keyboardId = id;
    this.labelsStale = true;
    const node = this.simulation.node(id);
    if (node) {
      const x = node.x * this.target.scale + this.target.x;
      const y = node.y * this.target.scale + this.target.y;
      if (Math.abs(x) > this.width / 2 - 24 || Math.abs(y) > this.height / 2 - 32) {
        this.following = false;
        this.target = { ...this.target, x: this.target.x - x, y: this.target.y - y };
      }
    }
    this.wake();
  }

  neighborInDirection(id: string, dx: number, dy: number): string | undefined {
    const from = this.simulation.node(id);
    return from && nodeInDirection(this.simulation.nodes, from, dx, dy)?.id;
  }

  zoomBy(factor: number, x = 0, y = 0): void {
    this.following = false;
    this.glide = { x: 0, y: 0 };
    this.target = zoomAt(this.target, factor, x, y, this.minScale());
    this.wake();
  }

  fit(): void {
    this.following = true;
    this.glide = { x: 0, y: 0 };
    this.wake();
  }

  private fitted(): Camera {
    return fitCamera(this.simulation.nodes, { width: this.width, height: this.height });
  }

  private minScale(): number {
    return Math.min(0.4, this.fitted().scale * 0.6);
  }

  private readPalette(): void {
    const style = getComputedStyle(this.canvas);
    const color = (name: string) => style.getPropertyValue(name).trim();
    this.palette = {
      accent: color("--accent"),
      node: color("--text-subtle"),
      surface: color("--surface"),
      text: color("--text-h"),
      font: style.fontFamily,
    };
  }

  // ---- Input ----

  private point(event: MouseEvent): Point {
    const box = this.canvas.getBoundingClientRect();
    return { x: event.clientX - box.left - box.width / 2, y: event.clientY - box.top - box.height / 2 };
  }

  private toGraph({ x, y }: Point): Point {
    return { x: (x - this.camera.x) / this.camera.scale, y: (y - this.camera.y) / this.camera.scale };
  }

  private screenRadius(node: GraphNode): number {
    return Math.max(2.5, node.radius * this.camera.scale ** 0.6);
  }

  private nodeAt(point: Point, reach: number): GraphNode | undefined {
    let best: GraphNode | undefined;
    let bestGap = reach;
    for (const node of this.simulation.nodes) {
      const x = node.x * this.camera.scale + this.camera.x - point.x;
      const y = node.y * this.camera.scale + this.camera.y - point.y;
      const gap = Math.hypot(x, y) - this.screenRadius(node);
      if (gap < bestGap) {
        best = node;
        bestGap = gap;
      }
    }
    return best;
  }

  private hover(id: string | null): void {
    if (this.hoveredId === id) return;
    this.hoveredId = id;
    this.labelsStale = true;
    this.canvas.dataset.over = String(id !== null);
    this.wake();
  }

  private onWheel = (event: WheelEvent) => {
    if (event.deltaY === 0) return;
    event.preventDefault();
    const { x, y } = this.point(event);
    // Trackpad pinches arrive as small ctrl+wheel steps.
    const speed = event.deltaMode !== 0 ? 0.045 : event.ctrlKey && Math.abs(event.deltaY) < 50 ? 0.01 : 0.002;
    this.zoomBy(Math.exp(-event.deltaY * speed), x, y);
  };

  private onPointerDown = (event: PointerEvent) => {
    if (event.target !== this.canvas || event.button !== 0 || this.pointers.size >= 2) return;
    const point = this.point(event);
    this.canvas.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, point);
    // Grabbing the view stops it where it is.
    this.glide = { x: 0, y: 0 };
    if (this.pointers.size === 2) {
      this.dropNode();
      this.press = undefined;
      this.moved = true;
      this.stopCamera();
      return;
    }
    this.moved = false;
    const node = this.nodeAt(point, event.pointerType === "mouse" ? 6 : 14);
    const at = this.toGraph(point);
    this.press = { pointer: event.pointerId, start: point, node, grabX: (node?.x ?? 0) - at.x, grabY: (node?.y ?? 0) - at.y };
    if (node) this.hover(node.id);
  };

  private onPointerMove = (event: PointerEvent) => {
    const point = this.point(event);
    const last = this.pointers.get(event.pointerId);
    if (!last) {
      if (event.pointerType !== "touch" && event.target === this.canvas) this.hover(this.nodeAt(point, 6)?.id ?? null);
      return;
    }
    if (this.pointers.size === 2) {
      this.pinch(event.pointerId, last, point);
      return;
    }

    if (!this.moved) {
      const { start } = this.press ?? { start: last };
      if (Math.hypot(point.x - start.x, point.y - start.y) < (event.pointerType === "mouse" ? 4 : 9)) return;
      this.moved = true;
      this.stopCamera();
      if (this.press?.node) {
        this.dragging = this.press.node;
        this.canvas.dataset.dragging = "true";
      }
    }
    this.pointers.set(event.pointerId, point);
    if (this.dragging && this.press) {
      const at = this.toGraph(point);
      this.simulation.hold(this.dragging, at.x + this.press.grabX, at.y + this.press.grabY, !this.motion.matches);
    } else {
      this.pan(point.x - last.x, point.y - last.y, event.timeStamp);
    }
    this.wake();
  };

  private onPointerEnd = (event: PointerEvent) => {
    if (!this.pointers.delete(event.pointerId)) return;
    if (this.pointers.size === 0) {
      this.dropNode();
      this.press = undefined;
      // Only a flick keeps gliding, not a drag that paused before release.
      if (this.motion.matches || event.timeStamp - this.lastPanAt > 60) this.glide = { x: 0, y: 0 };
      if (event.pointerType === "touch") this.hover(null);
    } else {
      this.glide = { x: 0, y: 0 };
    }
    this.wake();
  };

  private onClick = (event: MouseEvent) => {
    if (event.target !== this.canvas || (event.button !== 0 && event.button !== 1)) return;
    if (event.button === 0 && this.moved) return;
    const touch = "pointerType" in event && event.pointerType === "touch";
    const node = this.nodeAt(this.point(event), touch ? 14 : 6);
    if (!node) return;
    event.preventDefault();
    this.callbacks.onOpen(node.id, { newTab: event.button === 1 || event.metaKey || event.ctrlKey });
  };

  private pan(x: number, y: number, at: number): void {
    const elapsed = Math.max(1, at - this.lastPanAt);
    const share = elapsed > 60 ? 1 : easing(elapsed, 30);
    this.glide = {
      x: this.glide.x + (x / Math.max(elapsed, 8) - this.glide.x) * share,
      y: this.glide.y + (y / Math.max(elapsed, 8) - this.glide.y) * share,
    };
    this.lastPanAt = at;
    this.shift(x, y);
  }

  private pinch(id: number, last: Point, point: Point): void {
    const other = [...this.pointers].find(([key]) => key !== id)![1];
    const before = Math.hypot(last.x - other.x, last.y - other.y);
    const after = Math.hypot(point.x - other.x, point.y - other.y);
    this.pointers.set(id, point);
    const middle = { x: (point.x + other.x) / 2, y: (point.y + other.y) / 2 };
    this.shift((point.x - last.x) / 2, (point.y - last.y) / 2);
    this.camera = zoomAt(this.camera, after / Math.max(1, before), middle.x, middle.y, this.minScale());
    this.target = this.camera;
    this.labelsStale = true;
    this.wake();
  }

  private shift(x: number, y: number): void {
    this.camera = { ...this.camera, x: this.camera.x + x, y: this.camera.y + y };
    this.target = { ...this.target, x: this.target.x + x, y: this.target.y + y };
    this.labelsStale = true;
  }

  private stopCamera(): void {
    this.following = false;
    this.target = this.camera;
  }

  private dropNode(): void {
    if (!this.dragging) return;
    this.simulation.release(this.dragging);
    this.dragging = undefined;
    this.canvas.dataset.dragging = "false";
  }

  // ---- Frames ----

  private wake(): void {
    if (this.frame) return;
    this.lastFrameAt = 0;
    this.frame = requestAnimationFrame(this.draw);
  }

  private draw = (now: number) => {
    this.frame = 0;
    const { width, height, context, motion } = this;
    if (width <= 0 || height <= 0) return;
    const ratio = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }

    const elapsed = this.lastFrameAt ? Math.min(64, Math.max(0, now - this.lastFrameAt)) : stepMs;
    this.lastFrameAt = now;
    const between = this.advanceSimulation(elapsed);
    this.advanceCamera(elapsed);
    const fading = this.advanceAppearances(elapsed);

    context.setTransform(ratio, 0, 0, ratio, pixelWidth / 2, pixelHeight / 2);
    context.clearRect(-width, -height, width * 2, height * 2);
    const positions = new Map<GraphNode, Point>();
    for (const node of this.simulation.nodes) {
      const held = node === this.dragging;
      const x = held ? node.x : node.previousX + (node.x - node.previousX) * between;
      const y = held ? node.y : node.previousY + (node.y - node.previousY) * between;
      positions.set(node, { x: x * this.camera.scale + this.camera.x, y: y * this.camera.scale + this.camera.y });
    }

    const cameraMoving = this.camera !== this.target || this.glide.x !== 0 || this.glide.y !== 0;
    const graphMoving = this.simulation.moving && !motion.matches;
    if (graphMoving || cameraMoving) this.labelsStale = true;
    if (this.labelsStale && (now - this.labelsAt >= labelIntervalMs || motion.matches)) {
      this.chooseLabels(positions);
      this.labelsAt = now;
      this.labelsStale = false;
    }

    this.drawLinks(positions);
    this.drawNodes(positions);
    this.drawLabels(positions);
    context.globalAlpha = 1;

    if (graphMoving || cameraMoving || fading || this.labelsStale) this.frame = requestAnimationFrame(this.draw);
  };

  /** Runs the physics at a fixed pace on any display, returning how far this frame is between two steps. */
  private advanceSimulation(elapsed: number): number {
    if (this.motion.matches || !this.simulation.moving) return 1;
    this.stepDebt += elapsed;
    for (let i = 0; i < 2 && this.stepDebt >= stepMs; i += 1) {
      this.simulation.step();
      this.stepDebt -= stepMs;
    }
    // A slow device plays the motion slower instead of falling further behind.
    this.stepDebt = Math.min(this.stepDebt, stepMs);
    if (!this.simulation.moving) {
      this.simulation.rest();
      return 1;
    }
    return this.stepDebt / stepMs;
  }

  private advanceCamera(elapsed: number): void {
    if (this.simulation.nodes.length === 0) return;
    if (this.following) this.target = this.fitted();
    if (!this.placed || this.motion.matches) {
      this.placed = true;
      this.camera = this.target;
    }
    if (this.pointers.size === 0 && (this.glide.x || this.glide.y)) {
      this.shift(this.glide.x * elapsed, this.glide.y * elapsed);
      const keep = Math.exp(-elapsed / 220);
      this.glide = { x: this.glide.x * keep, y: this.glide.y * keep };
      if (Math.hypot(this.glide.x, this.glide.y) < 0.01) this.glide = { x: 0, y: 0 };
    }
    if (this.camera !== this.target) this.camera = easeCamera(this.camera, this.target, easing(elapsed, 80));

    const min = this.target.scale <= this.minScale() * 1.001;
    const max = this.target.scale >= maxScale * 0.999;
    if (min !== this.limits.min || max !== this.limits.max) {
      this.limits = { min, max };
      this.callbacks.onZoomLimits(this.limits);
    }
  }

  private focused(): GraphNode | undefined {
    return this.dragging ?? this.simulation.node(this.hoveredId) ?? this.simulation.node(this.keyboardId);
  }

  private advanceAppearances(elapsed: number): boolean {
    const share = this.motion.matches ? 1 : easing(elapsed, 70);
    const appearing = this.motion.matches ? 1 : easing(elapsed, 160);
    const focus = this.focused();
    let changing = false;
    for (const node of this.simulation.nodes) {
      let look = this.appearances.get(node.id);
      if (!look) {
        look = { shown: 0, light: 1, glow: 0, label: 0, labelWanted: false };
        this.appearances.set(node.id, look);
      }
      const light = !focus || focus === node || focus.neighbors.has(node.id) ? 1 : dimmed;
      const glow = focus ? Number(focus === node) : node.id === this.activeId ? 0.6 : 0;
      const label = look.labelWanted ? 1 : 0;
      changing ||= look.shown !== 1 || look.light !== light || look.glow !== glow || look.label !== label;
      look.shown = approach(look.shown, 1, appearing);
      look.light = approach(look.light, light, share);
      look.glow = approach(look.glow, glow, share);
      look.label = approach(look.label, label, share);
    }
    return changing;
  }

  private drawLinks(positions: ReadonlyMap<GraphNode, Point>): void {
    const { context, palette } = this;
    // Links sharing an opacity go into one path; separate strokes are slow.
    const plain = new Map<number, Path2D>();
    const accented = new Map<number, Path2D>();
    const add = (paths: Map<number, Path2D>, alpha: number, a: Point, b: Point) => {
      const level = Math.round(alpha * 20);
      if (level === 0) return;
      let path = paths.get(level);
      if (!path) paths.set(level, path = new Path2D());
      path.moveTo(a.x, a.y);
      path.lineTo(b.x, b.y);
    };
    for (const { source, target } of this.simulation.links) {
      const from = this.appearances.get(source.id)!;
      const to = this.appearances.get(target.id)!;
      const shown = Math.min(from.shown, to.shown);
      const glow = Math.max(from.glow, to.glow);
      const light = Math.min(from.light, to.light);
      add(plain, shown * light * (1 - glow) * 0.45, positions.get(source)!, positions.get(target)!);
      add(accented, shown * light * glow, positions.get(source)!, positions.get(target)!);
    }
    const lineWidth = Math.max(0.75, Math.min(2, 1.2 * Math.sqrt(this.camera.scale)));
    for (const [paths, color, thickness] of [[plain, palette.node, lineWidth], [accented, palette.accent, lineWidth + 0.5]] as const) {
      context.strokeStyle = color;
      context.lineWidth = thickness;
      for (const [level, path] of paths) {
        context.globalAlpha = level / 20;
        context.stroke(path);
      }
    }
  }

  private drawNodes(positions: ReadonlyMap<GraphNode, Point>): void {
    const { context, palette, width, height } = this;
    context.textAlign = "center";
    context.textBaseline = "middle";
    for (const [node, { x, y }] of positions) {
      const look = this.appearances.get(node.id)!;
      const radius = this.screenRadius(node) * look.shown * (1 + (this.focused() === node ? 0.15 * look.glow : 0));
      if (Math.abs(x) > width / 2 + radius + 8 || Math.abs(y) > height / 2 + radius + 8) continue;
      const active = node.id === this.activeId;
      const circle = (size: number) => {
        context.beginPath();
        context.arc(x, y, size, 0, Math.PI * 2);
      };
      // Hides the links underneath even while the node itself is faded.
      context.globalAlpha = 1;
      context.fillStyle = palette.surface;
      circle(radius);
      context.fill();

      if (active || node.id === this.keyboardId) {
        context.globalAlpha = look.light * (node.id === this.keyboardId ? 1 : 0.35);
        context.strokeStyle = palette.accent;
        context.lineWidth = node.id === this.keyboardId ? 2 : 3;
        circle(radius + 3.5);
        context.stroke();
      }

      const icon = this.labels.get(node.id)?.icon;
      if (icon && radius >= 5) {
        context.globalAlpha = look.light;
        context.strokeStyle = active || look.glow > 0.5 ? palette.accent : palette.node;
        context.lineWidth = 1.5;
        circle(radius);
        context.stroke();
        context.fillStyle = palette.text;
        context.font = `${radius * 1.25}px ${palette.font}`;
        context.fillText(icon, x, y + radius * 0.06);
        continue;
      }
      context.globalAlpha = look.light;
      context.fillStyle = active ? palette.accent : palette.node;
      circle(radius);
      context.fill();
      if (!active && look.glow > 0) {
        context.globalAlpha = look.light * look.glow;
        context.fillStyle = palette.accent;
        context.fill();
      }
    }
  }

  private labelText(node: GraphNode, full: boolean): string {
    const title = this.labels.get(node.id)?.title ?? "";
    const letters = Array.from(title);
    const limit = full ? 48 : maxLabelLetters;
    return letters.length > limit ? `${letters.slice(0, limit).join("")}…` : title;
  }

  private labelWidth(text: string): number {
    let width = this.labelWidths.get(text);
    if (width === undefined) {
      if (this.labelWidths.size > 5000) this.labelWidths.clear();
      this.context.font = `12px ${this.palette.font}`;
      width = this.context.measureText(text).width;
      this.labelWidths.set(text, width);
    }
    return width;
  }

  /** Shows as many titles as fit without overlapping, best-connected notes first. */
  private chooseLabels(positions: ReadonlyMap<GraphNode, Point>): void {
    const focus = this.focused();
    const rank = (node: GraphNode) => {
      if (node === focus) return Infinity;
      if (node.id === this.activeId) return 1e6;
      const related = focus?.neighbors.has(node.id) ? 1e3 : 0;
      // Already visible titles win ties, so they do not flicker while moving.
      return related + node.neighbors.size + (this.appearances.get(node.id)!.labelWanted ? 1.5 : 0);
    };
    const candidates: { node: GraphNode; rank: number }[] = [];
    for (const [node, { x, y }] of positions) {
      const look = this.appearances.get(node.id)!;
      if (Math.abs(x) < this.width / 2 + 20 && Math.abs(y) < this.height / 2 + 20) candidates.push({ node, rank: rank(node) });
      else look.labelWanted = false;
    }
    candidates.sort((a, b) => b.rank - a.rank);

    const cell = 40;
    const taken = new Map<string, { left: number; right: number; top: number; bottom: number }[]>();
    for (const { node } of candidates) {
      const look = this.appearances.get(node.id)!;
      const { x, y } = positions.get(node)!;
      const half = this.labelWidth(this.labelText(node, node === focus)) / 2 + 4;
      const top = y + this.screenRadius(node) + 3;
      const box = { left: x - half, right: x + half, top, bottom: top + 16 };
      const cells: string[] = [];
      for (let column = Math.floor(box.left / cell); column <= Math.floor(box.right / cell); column += 1) {
        for (let row = Math.floor(box.top / cell); row <= Math.floor(box.bottom / cell); row += 1) cells.push(`${column},${row}`);
      }
      const free = cells.every(key => (taken.get(key) ?? []).every(other =>
        box.right <= other.left || box.left >= other.right || box.bottom <= other.top || box.top >= other.bottom));
      look.labelWanted = node === focus || node.id === this.activeId || free;
      if (!look.labelWanted) continue;
      for (const key of cells) {
        const boxes = taken.get(key);
        if (boxes) boxes.push(box);
        else taken.set(key, [box]);
      }
    }
  }

  private drawLabels(positions: ReadonlyMap<GraphNode, Point>): void {
    const { context, palette } = this;
    const focus = this.focused();
    context.textAlign = "center";
    context.textBaseline = "top";
    context.lineJoin = "round";
    context.lineWidth = 3;
    context.strokeStyle = palette.surface;
    context.fillStyle = palette.text;
    const paint = (node: GraphNode) => {
      const look = this.appearances.get(node.id)!;
      const alpha = look.label * look.light * look.shown;
      if (alpha < 0.02) return;
      const { x, y } = positions.get(node)!;
      const text = this.labelText(node, node === focus);
      const top = y + this.screenRadius(node) + 5;
      context.font = `${node === focus || node.id === this.activeId ? "600 " : ""}12px ${palette.font}`;
      // The title under the pointer stays readable at the edge of the view.
      const slack = Math.max(0, this.width / 2 - this.labelWidth(text) / 2 - 6);
      const left = node === focus ? Math.max(-slack, Math.min(slack, x)) : x;
      context.globalAlpha = alpha;
      context.strokeText(text, left, top);
      context.fillText(text, left, top);
    };
    for (const node of positions.keys()) if (node !== focus) paint(node);
    if (focus) paint(focus);
  }
}
