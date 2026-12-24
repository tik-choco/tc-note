import { describe, expect, it } from "vitest";
import { easeCamera, easing, fitCamera, maxScale, zoomAt } from "../graphCamera";
import { GraphSimulation, nodeInDirection, type GraphNode, type Point } from "../graphSimulation";

const positions = (simulation: GraphSimulation) => simulation.nodes.map(({ id, x, y }) => ({ id, x, y }));
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function settled(ids: string[], links: { from: string; to: string }[], remembered?: Map<string, Point>) {
  const simulation = new GraphSimulation(remembered);
  simulation.update(ids, links);
  simulation.settle();
  return simulation;
}

describe("graph simulation", () => {
  it("settles 300 notes the same way regardless of input order", () => {
    const ids = Array.from({ length: 300 }, (_, i) => `note-${i}`);
    const links = ids.slice(1).map((id, i) => ({ from: ids[i], to: id }));
    const simulation = settled(ids, links);
    expect(simulation.moving).toBe(false);
    expect(simulation.nodes.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
    expect(positions(settled([...ids].reverse(), [...links].reverse()))).toEqual(positions(simulation));
  });

  it("leaves the layout at rest when a save changes neither notes nor links", () => {
    const simulation = settled(["a", "b"], [{ from: "a", to: "b" }]);
    expect(simulation.update(["b", "a"], [{ from: "a", to: "b" }])).toBe(false);
    expect(simulation.moving).toBe(false);
  });

  it("keeps existing notes in place and starts a new one beside its link", () => {
    const simulation = settled(["a", "b", "c"], [{ from: "a", to: "b" }]);
    const before = positions(simulation);
    simulation.update(["a", "b", "c", "d"], [{ from: "a", to: "b" }, { from: "c", to: "d" }]);
    expect(positions(simulation).slice(0, 3)).toEqual(before);
    expect(distance(simulation.node("d")!, simulation.node("c")!)).toBeLessThanOrEqual(30);
    expect(simulation.moving).toBe(true);
  });

  it("resumes from the remembered positions", () => {
    const remembered = new Map<string, Point>();
    const simulation = settled(["a", "b"], [], remembered);
    simulation.remember();
    const reopened = new GraphSimulation(remembered);
    reopened.update(["a", "b"], []);
    expect(positions(reopened)).toEqual(positions(simulation));
  });

  it("pulls linked notes along with a dragged one and springs back on release", () => {
    const simulation = settled(["a", "b"], [{ from: "a", to: "b" }]);
    const a = simulation.node("a")!;
    const b = simulation.node("b")!;
    simulation.hold(a, 600, 0, true);
    for (let i = 0; i < 120; i += 1) simulation.step();
    expect([a.x, a.y]).toEqual([600, 0]);
    expect(b.x).toBeGreaterThan(300);
    simulation.release(a);
    simulation.settle();
    expect(Math.hypot(a.x, a.y)).toBeLessThan(200);
  });

  it("moves between notes by direction", () => {
    const at = (id: string, x: number, y: number) => ({ id, x, y }) as GraphNode;
    const nodes = [at("center", 0, 0), at("right", 50, 10), at("far", 200, 0), at("up", 5, -40)];
    expect(nodeInDirection(nodes, nodes[0], 1, 0)?.id).toBe("right");
    expect(nodeInDirection(nodes, nodes[0], 0, -1)?.id).toBe("up");
    expect(nodeInDirection(nodes, nodes[0], -1, 0)).toBeUndefined();
  });
});

describe("graph camera", () => {
  it("keeps the point under the pointer still throughout an eased zoom", () => {
    const start = { x: 30, y: -20, scale: 1 };
    const target = zoomAt(start, 2, 80, 40, 0.1);
    const under = { x: (80 - start.x) / start.scale, y: (40 - start.y) / start.scale };
    for (const camera of [easeCamera(start, target, 0.3), target]) {
      expect(under.x * camera.scale + camera.x).toBeCloseTo(80);
      expect(under.y * camera.scale + camera.y).toBeCloseTo(40);
    }
  });

  it("limits the zoom and fits every node inside the view", () => {
    const camera = { x: 0, y: 0, scale: 1 };
    expect(zoomAt(camera, 100, 0, 0, 0.2).scale).toBe(maxScale);
    expect(zoomAt(camera, 0.001, 0, 0, 0.2).scale).toBe(0.2);
    const nodes = [{ x: -900, y: 100 }, { x: 1500, y: 700 }];
    const fitted = fitCamera(nodes, { width: 300, height: 200 });
    for (const { x, y } of nodes) {
      expect(Math.abs(x * fitted.scale + fitted.x)).toBeLessThan(150);
      expect(Math.abs(y * fitted.scale + fitted.y)).toBeLessThan(100);
    }
  });

  it("eases by the same amount at any refresh rate", () => {
    const at60 = 1 - (1 - easing(1000 / 60, 80)) ** 6;
    const at120 = 1 - (1 - easing(1000 / 120, 80)) ** 12;
    expect(at120).toBeCloseTo(at60);
  });
});
