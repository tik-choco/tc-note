import {
  forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY,
  type Simulation, type SimulationLinkDatum,
} from "d3-force";
import type { NoteLink } from "./noteGraph";

export interface GraphNode {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx?: number | null;
  fy?: number | null;
  /** Position one step ago, so frames between two steps can be interpolated. */
  previousX: number;
  previousY: number;
  neighbors: Set<string>;
  radius: number;
}

export interface GraphLink extends SimulationLinkDatum<GraphNode> {
  source: GraphNode;
  target: GraphNode;
}

export interface Point {
  x: number;
  y: number;
}

const restingAlpha = 0.001;
const maxSettleSteps = 400;

function hashId(id: string, seed: number): number {
  let hash = seed;
  for (let i = 0; i < id.length; i += 1) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  // Similar ids would otherwise land next to each other.
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 2 ** 32;
}

function scatter(id: string, spread: number): Point {
  const angle = 2 * Math.PI * hashId(id, 2166136261);
  const radius = spread * Math.sqrt(hashId(id, 3421674724));
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

/** A force layout that keeps running nodes in place when the notes or links change. */
export class GraphSimulation {
  nodes: GraphNode[] = [];
  links: GraphLink[] = [];
  private byId = new Map<string, GraphNode>();
  private topology = "";
  private readonly remembered: Map<string, Point>;
  private readonly simulation: Simulation<GraphNode, GraphLink>;
  private readonly linkForce = forceLink<GraphNode, GraphLink>([]).distance(link =>
    52 + link.source.radius + link.target.radius);

  /** `remembered` outlives the simulation, so a reopened graph resumes where it was. */
  constructor(remembered: Map<string, Point> = new Map()) {
    this.remembered = remembered;
    this.simulation = forceSimulation<GraphNode, GraphLink>([])
      .velocityDecay(0.32)
      .force("link", this.linkForce)
      .force("charge", forceManyBody<GraphNode>().strength(-190).distanceMax(700))
      .force("collide", forceCollide<GraphNode>(node => node.radius + 7).strength(0.7))
      .force("x", forceX<GraphNode>(0).strength(0.055))
      .force("y", forceY<GraphNode>(0).strength(0.055))
      .stop();
  }

  get moving(): boolean {
    return this.nodes.length > 0 &&
      (this.simulation.alpha() >= restingAlpha || this.simulation.alphaTarget() > 0);
  }

  node(id: string | null): GraphNode | undefined {
    return id === null ? undefined : this.byId.get(id);
  }

  /** Returns whether the graph changed. */
  update(noteIds: readonly string[], noteLinks: readonly NoteLink[]): boolean {
    const ids = [...noteIds].sort();
    const included = new Set(ids);
    const pairs = noteLinks.filter(({ from, to }) => included.has(from) && included.has(to))
      .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : 1));
    const topology = JSON.stringify([ids, pairs.map(({ from, to }) => [from, to])]);
    if (topology === this.topology) return false;
    this.topology = topology;
    this.remember();

    const neighbors = new Map(ids.map(id => [id, new Set<string>()]));
    for (const { from, to } of pairs) {
      neighbors.get(from)!.add(to);
      neighbors.get(to)!.add(from);
    }

    const previous = this.byId;
    const spread = 30 * Math.sqrt(ids.length);
    let placed = 0;
    this.nodes = ids.map(id => {
      const linked = neighbors.get(id)!;
      const radius = Math.min(16, 5 + 1.8 * Math.sqrt(linked.size));
      const existing = previous.get(id);
      if (existing) {
        placed += 1;
        existing.neighbors = linked;
        existing.radius = radius;
        return existing;
      }
      let point = this.remembered.get(id);
      if (point) placed += 1;
      else {
        // A new note grows out of a note it is linked to.
        const anchorId = [...linked].find(neighbor => this.remembered.has(neighbor));
        const anchor = anchorId === undefined ? undefined : this.remembered.get(anchorId);
        const offset = scatter(id, anchor ? 30 : spread);
        point = { x: (anchor?.x ?? 0) + offset.x, y: (anchor?.y ?? 0) + offset.y };
      }
      return { id, ...point, previousX: point.x, previousY: point.y, vx: 0, vy: 0, neighbors: linked, radius };
    });
    this.byId = new Map(this.nodes.map(node => [node.id, node]));
    this.links = pairs.map(({ from, to }) => ({ source: this.byId.get(from)!, target: this.byId.get(to)! }));

    this.simulation.nodes(this.nodes);
    this.linkForce.links(this.links);
    const warmth = previous.size ? this.simulation.alpha() : 0;
    this.simulation.alpha(placed === 0 ? 1 : placed === ids.length && !previous.size ? 0.02 : Math.max(warmth, 0.3));
    return true;
  }

  step(): void {
    for (const node of this.nodes) {
      node.previousX = node.x;
      node.previousY = node.y;
    }
    this.simulation.tick();
  }

  /** Advance without showing it, until the layout rests, cools to `alpha`, or runs out of time. */
  settle(alpha = restingAlpha, budgetMs = Infinity): void {
    const deadline = performance.now() + budgetMs;
    for (let i = 0; i < maxSettleSteps && this.simulation.alpha() > alpha; i += 1) {
      this.step();
      if (performance.now() > deadline) break;
    }
    if (this.simulation.alpha() <= restingAlpha) this.rest();
  }

  rest(): void {
    this.simulation.alpha(0);
    for (const node of this.nodes) {
      node.previousX = node.x;
      node.previousY = node.y;
      node.vx = 0;
      node.vy = 0;
    }
  }

  /** Hold a node at a point. With `warm`, the rest of the graph follows it. */
  hold(node: GraphNode, x: number, y: number, warm: boolean): void {
    node.fx = x;
    node.fy = y;
    node.x = x;
    node.y = y;
    if (warm) this.simulation.alphaTarget(0.3).alpha(Math.max(this.simulation.alpha(), 0.3));
    else {
      node.previousX = x;
      node.previousY = y;
    }
  }

  release(node: GraphNode): void {
    node.fx = null;
    node.fy = null;
    this.simulation.alphaTarget(0);
  }

  remember(): void {
    for (const { id, x, y } of this.nodes) this.remembered.set(id, { x, y });
  }
}

/** The closest node lying roughly in the direction of an arrow key. */
export function nodeInDirection(nodes: readonly GraphNode[], from: GraphNode, dx: number, dy: number): GraphNode | undefined {
  let best: GraphNode | undefined;
  let bestCost = Infinity;
  for (const node of nodes) {
    if (node === from) continue;
    const x = node.x - from.x;
    const y = node.y - from.y;
    const ahead = x * dx + y * dy;
    const aside = Math.abs(x * dy - y * dx);
    if (ahead <= 0 || aside > ahead * 2) continue;
    const cost = ahead + aside * 2;
    if (cost < bestCost) {
      best = node;
      bestCost = cost;
    }
  }
  return best;
}
