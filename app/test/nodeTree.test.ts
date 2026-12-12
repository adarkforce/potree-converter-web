import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { HierarchyPiece } from "../src/viewer/nodes/hierarchyPiece.js";
import { NodeTree, type GeometryNode } from "../src/viewer/nodes/nodeTree.js";

type Row = readonly [
  type: number,
  mask: number,
  points: number,
  offset: bigint,
  size: bigint,
];

function piece(rows: readonly Row[]): HierarchyPiece {
  const view = new DataView(new ArrayBuffer(rows.length * 22));
  rows.forEach(([type, mask, points, offset, size], i) => {
    view.setUint8(i * 22, type);
    view.setUint8(i * 22 + 1, mask);
    view.setUint32(i * 22 + 2, points, true);
    view.setBigInt64(i * 22 + 6, offset, true);
    view.setBigInt64(i * 22 + 14, size, true);
  });
  return new HierarchyPiece(view.buffer);
}

class Node {
  readonly children: (Node | null)[] = Array(8).fill(null) as null[];
  readonly oneTimeDisposeHandlers: never[] = [];
  level = 0;
  spacing = 8;
  parent: Node | null = null;
  numPoints = 0;
  loaded = false;
  geometry = null;
  wantedIn = 9;
  knownIn = 9;
  shownIn = 9;
  listedIn = 9;
  measured = 9;
  guess = 9;
  readonly index: number;
  constructor(
    readonly name: string,
    readonly octreeGeometry: unknown,
    readonly boundingBox: THREE.Box3,
  ) {
    this.index = Number(name.slice(-1)) || 0;
  }
}

/** A root that is a cube of 8 and has `depth` levels below it, when told. */
function treeOf(depth?: number) {
  const root = new Node(
    "r",
    "geometry",
    new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(8, 8, 8)),
  );
  const tree = new NodeTree({
    pcoGeometry: {
      root,
      loader: { metadata: { hierarchy: { firstChunkSize: 44, depth } } },
    },
  } as never);
  return { tree, root: root as unknown as GeometryNode };
}

/** The root has the octants 0 and 5 as children; the second continues in a piece of its own. */
const rootPiece = () =>
  piece([
    [0, 0b00100001, 10, 0n, 8n],
    [0, 0, 7, 100n, 8n],
    [2, 0, 3, 500n, 44n],
  ]);

describe("NodeTree", () => {
  it("begins with a root that has no round and no measure of its own", () => {
    const { root } = treeOf();
    expect([
      root.wantedIn,
      root.knownIn,
      root.shownIn,
      root.listedIn,
      root.measured,
      root.guess,
    ]).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("finds the root by its box", () => {
    const { tree, root } = treeOf();
    expect(tree.nodeAt(root.boundingBox)).toBe(root);
  });

  it("has the levels that the hierarchy says", () => {
    expect(treeOf(5).tree.levels).toBe(5);
  });

  it("has no levels when the hierarchy does not say", () => {
    expect(treeOf().tree.levels).toBe(0);
  });

  it("knows about the root only the first piece, which continues, before it is opened", () => {
    const { tree, root } = treeOf();
    expect(tree.recordOf(root)).toEqual({
      continues: true,
      points: 0,
      place: { offset: 0n, size: 44n },
      children: [],
    });
    expect(tree.continues(root)).toBe(true);
  });

  describe("once the root is opened", () => {
    const opened = () => {
      const { tree, root } = treeOf();
      tree.open(root, rootPiece());
      return { tree, root };
    };

    it("is open and no longer continues", () => {
      const { tree, root } = opened();
      expect([tree.isOpen(root), tree.continues(root)]).toEqual([true, false]);
    });

    it("has the points of its record", () => {
      expect(opened().root.numPoints).toBe(10);
    });

    it("has the children of its record in their octants", () => {
      const { root } = opened();
      expect(root.children.map((child) => child?.name ?? null)).toEqual([
        "r0",
        null,
        null,
        null,
        null,
        "r5",
        null,
        null,
      ]);
    });

    it("gives a child its level, its spacing, its parent, its points and a clean start", () => {
      const { root } = opened();
      const child = root.children[0]!;
      expect({
        level: child.level,
        spacing: child.spacing,
        parent: child.parent,
        points: child.numPoints,
        rounds: [child.wantedIn, child.knownIn, child.shownIn, child.listedIn],
        measures: [child.measured, child.guess],
      }).toEqual({
        level: 1,
        spacing: 4,
        parent: root,
        points: 7,
        rounds: [0, 0, 0, 0],
        measures: [0, 0],
      });
    });

    it("gives a child the half of the root's box in its octant", () => {
      const { root } = opened();
      const box = root.children[5]!.boundingBox;
      expect([box.min.toArray(), box.max.toArray()]).toEqual([
        [4, 0, 4],
        [8, 4, 8],
      ]);
    });

    it("gives a child in the octant above the middle the half of the root's box over it", () => {
      const { tree, root } = treeOf();
      tree.open(
        root,
        piece([
          [0, 0b00000100, 10, 0n, 8n],
          [0, 0, 7, 100n, 8n],
        ]),
      );
      const box = root.children[2]!.boundingBox;
      expect([box.min.toArray(), box.max.toArray()]).toEqual([
        [0, 4, 0],
        [4, 8, 4],
      ]);
    });

    it("gives a child the octree of the root, and finds it by its box", () => {
      const { tree, root } = opened();
      const child = root.children[0]!;
      expect([
        (child as unknown as Node).octreeGeometry,
        tree.nodeAt(child.boundingBox),
      ]).toEqual(["geometry", child]);
    });

    it("reads a child's record where the piece has it", () => {
      const { tree, root } = opened();
      expect(tree.recordOf(root.children[0]!)).toEqual({
        continues: false,
        points: 7,
        place: { offset: 100n, size: 8n },
        children: [],
      });
    });

    it("says of a child that begins another piece that it continues, and of the other that it does not", () => {
      const { tree, root } = opened();
      expect([
        tree.continues(root.children[5]!),
        tree.continues(root.children[0]!),
      ]).toEqual([true, false]);
    });

    it("opens a second time without making its children again", () => {
      const { tree, root } = opened();
      const [first] = root.children;
      tree.open(root, rootPiece());
      expect(root.children[0]).toBe(first);
    });

    it("keeps the points that have come when it is opened again after", () => {
      const { tree, root } = opened();
      tree.close(root);
      tree.count(root, 12);
      tree.open(root, rootPiece());
      expect(root.numPoints).toBe(12);
    });

    it("forgets what is below it when it is closed", () => {
      const { tree, root } = opened();
      tree.close(root);
      expect([
        tree.isOpen(root),
        root.children.every((child) => !child),
      ]).toEqual([false, true]);
    });

    it("opens a child with its own record, and has no piece of its own to count then", () => {
      const { tree, root } = opened();
      const child = root.children[0]!;
      tree.open(child, null);
      expect([tree.isOpen(child), tree.pieceBytes(child)]).toEqual([true, 0]);
    });

    it("counts the bytes of the piece that a node begins", () => {
      const { tree, root } = opened();
      expect(tree.pieceBytes(root)).toBe(3 * 22 + 3 * 4);
    });
  });

  it("counts the points of a node that have come, and keeps them when the node is opened", () => {
    const { tree, root } = treeOf();
    tree.count(root, 12);
    tree.open(root, rootPiece());
    expect(root.numPoints).toBe(12);
  });

  describe("holds a node", () => {
    const chain = () => {
      const { tree, root } = treeOf();
      tree.open(root, rootPiece());
      const child = root.children[0]!;
      const below = new Node(
        "r00",
        null,
        new THREE.Box3(),
      ) as unknown as GeometryNode;
      Object.assign(below, { parent: child });
      child.children[0] = below;
      return { tree, root, child, below };
    };

    it("when every node above it knows it", () => {
      const { tree, below } = chain();
      expect(tree.holds(below)).toBe(true);
    });

    it("when the root is asked", () => {
      const { tree, root } = chain();
      expect(tree.holds(root)).toBe(true);
    });

    it("not when its parent has forgotten it", () => {
      const { tree, child, below } = chain();
      child.children[0] = null;
      expect(tree.holds(below)).toBe(false);
    });

    it("not when it has no parent and is not the root", () => {
      const { tree } = chain();
      const orphan = new Node("x1", null, new THREE.Box3());
      expect(tree.holds(orphan as unknown as GeometryNode)).toBe(false);
    });

    it("not when its parent is not loaded and is forgotten by the root", () => {
      const { tree, root, below } = chain();
      root.children[0] = null;
      expect(tree.holds(below)).toBe(false);
    });

    it("whatever is above its parent, when its parent is loaded", () => {
      const { tree, root, child, below } = chain();
      child.loaded = true;
      root.children[0] = null;
      expect(tree.holds(below)).toBe(true);
    });
  });
});
