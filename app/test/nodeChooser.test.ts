import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { NodeChooser } from "../src/viewer/nodes/nodeChooser.js";
import type { GeometryNode, NodeTree } from "../src/viewer/nodes/nodeTree.js";
import { randoms } from "./packedPointsFixture.js";
import { octree } from "./octreeFixture.js";

describe("NodeChooser", () => {
  const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 1e5);
  camera.up.set(0, 0, 1);
  const look = (x: number, y: number, z: number) => {
    camera.position.set(x, y, z);
    camera.lookAt(32, 32, 32);
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  };
  const { root, all } = octree(5, randoms(4));
  const chooser = new NodeChooser(
    { root } as unknown as NodeTree,
    new THREE.Object3D(),
  );
  const limits = { points: 1e9, leastSpacing: 0.4, half: 500, faithfulness: 1 };

  /** From above a corner, with as many points as the test says. */
  const fromCorner = (points: number) => {
    look(-60, -70, 80);
    const choice = chooser.choose(
      camera,
      { ...limits, points },
      () => false,
      () => {},
    );
    return { ...choice, nodes: [...choice.nodes] };
  };

  it("with points for all, takes the 1211 nodes it sees and says the view is not full", () => {
    const { full, nodes } = fromCorner(1e9);
    expect([full, nodes.length]).toEqual([false, 1211]);
  });

  it("takes each node after the one above it", () => {
    const seen = new Set<GeometryNode>();
    for (const node of fromCorner(1e9).nodes) {
      expect(node.parent === null || seen.has(node.parent)).toBe(true);
      seen.add(node);
    }
  });

  it("with points for 30.5 nodes, takes the first 30 that it takes with points for all, and says the view is full", () => {
    const part = fromCorner(30_500);
    expect(part).toMatchObject({ full: true, points: 30_000 });
    expect(part.nodes).toEqual(fromCorner(1e9).nodes.slice(0, 30));
  });

  it("leaves out what is not in the picture, and nothing that is", () => {
    look(32, 32, 33);
    camera.lookAt(64, 32, 33);
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    const chosen = new Set(
      chooser.choose(
        camera,
        limits,
        () => false,
        () => {},
      ).nodes,
    );
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(
        camera.projectionMatrix,
        camera.matrixWorldInverse,
      ),
    );
    const missing = all.filter(
      (node) =>
        node.level <= 3 &&
        frustum.intersectsBox(node.boundingBox) &&
        !chosen.has(node),
    );
    expect(missing.map(({ name }) => name)).toEqual([]);
    expect(
      [...chosen].filter(
        (node) => node.level > 0 && !frustum.intersectsBox(node.boundingBox),
      ),
    ).toEqual([]);
    expect(chosen.size).toBeLessThan(all.length / 2);
  });

  it("holds on to what is drawn while the camera moves a little", () => {
    const at = (
      distance: number,
      drawn: ReadonlySet<GeometryNode>,
      faithfulness: number,
    ) => {
      look(32 - distance, 32, 32);
      return new Set(
        chooser.choose(
          camera,
          { ...limits, leastSpacing: 3, faithfulness },
          (node) => drawn.has(node),
          () => {},
        ).nodes,
      );
    };
    const changes = (faithfulness: number) => {
      let [drawn, count] = [at(400, new Set(), faithfulness), 0];
      for (let i = 1; i <= 40; i++) {
        const next = at(400 + (i % 2) * 8, drawn, faithfulness);
        count += [...drawn].filter((node) => !next.has(node)).length;
        drawn = next;
      }
      return count;
    };
    expect(changes(1.2)).toBe(0);
    // Without faithfulness the same steps change what is drawn: they test something.
    expect(changes(1)).toBeGreaterThan(0);
  });

  it("with points for exactly 30 nodes, takes 30 and says the view is full", () => {
    const part = fromCorner(30_000);
    expect([part.nodes.length, part.points, part.full]).toEqual([
      30,
      30_000,
      true,
    ]);
  });

  it("with points for less than one node, takes the first one all the same", () => {
    const part = fromCorner(500);
    expect([part.nodes.length, part.points, part.full]).toEqual([
      1,
      1000,
      true,
    ]);
  });

  describe("guesses what the points are apart", () => {
    const measured = (node: GeometryNode, spacing: number) => {
      node.measured = spacing;
    };

    it("for the root, as its spacing in the octree when none is measured", () => {
      root.measured = 0;
      fromCorner(1e9);
      expect(root.guess).toBe(2);
    });

    it("for the root, as what is measured when it is", () => {
      measured(root, 3);
      fromCorner(1e9);
      measured(root, 0);
      expect(root.guess).toBe(3);
    });

    it("for a child with nothing measured, as half of the node above it", () => {
      measured(root, 3);
      const [, child] = fromCorner(1e9).nodes;
      measured(root, 0);
      expect(child!.guess).toBe(1.5);
    });

    it("for a child, as what is measured when it is", () => {
      const [, child] = fromCorner(1e9).nodes;
      measured(child!, 0.7);
      fromCorner(1e9);
      measured(child!, 0);
      expect(child!.guess).toBe(0.7);
    });
  });

  it("takes first the nodes around the eye, the shallowest first, when it is inside the cloud", () => {
    look(31, 30, 29);
    camera.lookAt(50, 50, 50);
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    const { nodes } = chooser.choose(
      camera,
      limits,
      () => false,
      () => {},
    );
    expect(nodes.slice(0, 7).map(({ level }) => level)).toEqual([
      0, 1, 1, 2, 2, 3, 3,
    ]);
  });

  it("takes the nodes of a wide octree from far away one level after the other", () => {
    const wide = octree(5, randoms(3), 0.9);
    const far = new NodeChooser(
      { root: wide.root } as unknown as NodeTree,
      new THREE.Object3D(),
    );
    camera.position.set(400, 32, 32);
    camera.lookAt(32, 32, 32);
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    const { nodes } = far.choose(
      camera,
      { ...limits, leastSpacing: 0.1 },
      () => false,
      () => {},
    );
    const levels = nodes.map(({ level }) => level);
    expect(nodes.length).toBeGreaterThan(5000);
    expect(levels).toEqual(levels.toSorted((a, b) => a - b));
  });
});
