import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { DrawnTable } from "../src/viewer/gpu/drawnTable.js";
import type { GeometryNode } from "../src/viewer/nodes/nodeTree.js";
import { randoms } from "./packedPointsFixture.js";
import { octree } from "./octreeFixture.js";

describe("DrawnTable", () => {
  it("leads the shader from any point to the finest node drawn at its place", () => {
    const random = randoms(3);
    const { root, all } = octree(5, random);
    const drawn = new Set<GeometryNode>([root]);
    for (const node of all)
      if (node.parent && drawn.has(node.parent) && random() < 0.7)
        drawn.add(node);
    const table = new DrawnTable({
      origin: { x: 1000, y: -50, z: 7 },
      placeOf: () => ({ start: [0.25, 0.5, 0.75], step: [1, 2, 3] }),
      radiusOf: (node) => node.name.length,
    });
    // Filled twice: the second fill must leave nothing of the first.
    table.fill(all, all.length);
    table.fill([...drawn], drawn.size);
    const { nodes, words, floats, corners } = table;
    expect(new Set(nodes)).toEqual(drawn);
    expect(nodes.length).toBe(drawn.size);
    expect(table.points).toBe(
      [...drawn].reduce((sum, { numPoints }) => sum + numPoints, 0),
    );
    let finer = 0;
    for (let i = 0; i < 4000; i++) {
      const first = Math.floor(random() * nodes.length);
      const { min } = nodes[first]!.boundingBox;
      const side = floats[first * 12 + 3]!;
      const inBox = [random() * side, random() * side, random() * side] as [
        number,
        number,
        number,
      ];
      const place = new THREE.Vector3(...inBox).add(min);
      // What radiusAt() in the shader does.
      let [at, half, rest] = [first, side / 2, [...inBox]];
      for (;;) {
        const children = words[at * 12 + 8]!;
        const high = rest.map((value) => value >= half);
        const octant =
          (high[0] ? 4 : 0) | (high[1] ? 2 : 0) | (high[2] ? 1 : 0);
        if (((children >>> octant) & 1) === 0) break;
        const before = children & ((1 << octant) - 1);
        at =
          (children >>> 8) +
          [...before.toString(2)].filter((bit) => bit === "1").length;
        rest = rest.map((value, axis) => value - (high[axis] ? half : 0));
        half /= 2;
      }
      let finest = nodes[first]!;
      for (
        let below: GeometryNode | null | undefined = finest;
        below;
        below = finest.children.find(
          (child) =>
            child && drawn.has(child) && child.boundingBox.containsPoint(place),
        )
      )
        finest = below;
      if (finest !== nodes[first]) finer++;
      expect(nodes[at]!.name).toBe(finest.name);
      expect(floats[at * 12 + 7]).toBe(finest.name.length);
    }
    expect(finer).toBeGreaterThan(300);
    nodes.forEach(({ boundingBox: { min } }, i) =>
      expect([...corners.slice(i * 3, i * 3 + 3)]).toEqual([
        1000.25 + min.x,
        -49.5 + min.y,
        7.75 + min.z,
      ]),
    );
  });

  describe("with a node that has one child drawn", () => {
    type Fake = {
      name: string;
      numPoints: number;
      listedIn: number;
      children: (Fake | undefined)[];
      boundingBox: THREE.Box3;
    };
    const fake = (name: string, min: number, side: number): Fake => ({
      name,
      numPoints: name.length,
      listedIn: 0,
      children: [],
      boundingBox: new THREE.Box3(
        new THREE.Vector3(min, min + 1, min + 2),
        new THREE.Vector3(min + side, min + 1 + side, min + 2 + side),
      ),
    });
    const parent = fake("r", 10, 8);
    const child = fake("r5", 14, 4);
    parent.children[5] = child;
    const table = new DrawnTable({
      origin: { x: 100, y: 200, z: 300 },
      placeOf: (node) =>
        node === (parent as unknown)
          ? { start: [1, 2, 3], step: [0.5, 0.25, 0.125] }
          : undefined,
      radiusOf: () => 0.75,
    });
    table.fill([parent, child] as unknown as GeometryNode[], 2);

    it("writes the step, the side, the start and the radius of a node as its floats", () => {
      expect([...table.floats.slice(0, 8)]).toEqual([
        0.5, 0.25, 0.125, 8, 1, 2, 3, 0.75,
      ]);
    });

    it("writes the octants that have a child, and the place of the first child, as its children word", () => {
      expect(table.words[8]).toBe((1 << 5) | (1 << 8));
    });

    it("writes the corner of a node in the scene as the origin of the cloud plus its box plus its start", () => {
      expect([...table.corners.slice(0, 3)]).toEqual([111, 213, 315]);
    });

    it("tells the origin of the cloud that its nodes are placed from", () => {
      expect(table.origin).toEqual({ x: 100, y: 200, z: 300 });
    });

    it("counts the points of the nodes together", () => {
      expect(table.points).toBe(3);
    });

    it("writes a node with no place as if it were at its corner, with steps of nothing", () => {
      expect([...table.floats.slice(12, 20)]).toEqual([
        0, 0, 0, 4, 0, 0, 0, 0.75,
      ]);
      expect([...table.corners.slice(3, 6)]).toEqual([114, 215, 316]);
    });
  });

  it("has another version each time that it is filled", () => {
    const { root } = octree(1, randoms(1));
    const table = new DrawnTable({
      origin: { x: 0, y: 0, z: 0 },
      placeOf: () => undefined,
      radiusOf: () => 0,
    });
    const versions = [1, 2].map(() => {
      table.fill([root], 1);
      return table.version;
    });
    expect(versions).toEqual([1, 2]);
  });

  describe("with a chain of nodes, each the only child of the one above it", () => {
    const chain = (length: number): GeometryNode[] => {
      const nodes = Array.from({ length }, (_, i) => ({
        name: `r${i}`,
        numPoints: 1,
        listedIn: 0,
        children: [] as unknown[],
        boundingBox: new THREE.Box3(
          new THREE.Vector3(i, 0, 0),
          new THREE.Vector3(i + 1, 1, 1),
        ),
      }));
      nodes.forEach((node, i) => {
        if (i + 1 < length) node.children[0] = nodes[i + 1];
      });
      return nodes as unknown as GeometryNode[];
    };
    const newTable = () =>
      new DrawnTable({
        origin: { x: 0, y: 0, z: 0 },
        placeOf: () => undefined,
        radiusOf: () => 0,
      });

    it("holds the corners of all of 1500 nodes, filled after a few", () => {
      const table = newTable();
      table.fill(chain(3), 3);
      table.fill(chain(1500), 1500);
      expect([...table.corners.slice(1499 * 3, 1500 * 3)]).toEqual([
        1499, 0, 0,
      ]);
    });

    it("keeps the same memory when filled again with as many nodes as it holds", () => {
      const table = newTable();
      table.fill(chain(1024), 1024);
      const { words } = table;
      table.fill(chain(1024), 1024);
      expect(table.words).toBe(words);
    });
  });
});
