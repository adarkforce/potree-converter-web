import type { GeometryNode } from "../nodes/nodeTree.js";

/** In the table, for each node. */
export const NODE_WORDS = 12;

/** `start` and `step`: of the node's points, from its corner. */
type Placed = {
  readonly start: readonly number[];
  readonly step: readonly number[];
};
/** What the table reads of the cloud. */
type Cloud = {
  readonly origin: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  };
  readonly placeOf: (node: GeometryNode) => Placed | undefined;
  readonly radiusOf: (node: GeometryNode) => number;
};

const NOWHERE: Placed = { start: [0, 0, 0], step: [0, 0, 0] };

/** What the shaders need to know about the nodes that are drawn. It is filled again whenever others are, in the same memory. */
export class DrawnTable {
  /** Another one each time that it is filled. */
  version = 0;
  /** Parents first, and the children of one node next to each other. */
  readonly nodes: GeometryNode[] = [];
  /** Of the nodes together. */
  points = 0;
  words = new Uint32Array(0);
  floats = new Float32Array(0);
  /** Of each node's points, in the scene: three numbers. */
  corners = new Float64Array(0);

  constructor(private readonly cloud: Cloud) {}

  /** Of the cloud in the scene: the nodes' boxes are from it. */
  get origin(): Cloud["origin"] {
    return this.cloud.origin;
  }

  /** With the first `count` of some nodes, each after the one above it. */
  fill(from: readonly GeometryNode[], count: number): void {
    const version = ++this.version;
    this.makeRoom(count);
    for (let i = 0; i < count; i++) from[i]!.listedIn = version;
    const { nodes } = this;
    nodes[0] = from[0]!;
    this.points = 0;
    let known = 1;
    for (let index = 0; index < count; index++) {
      const node = nodes[index]!;
      const first = known;
      let mask = 0;
      for (let octant = 0; octant < 8; octant++) {
        const child = node.children[octant];
        if (!child || child.listedIn !== version) continue;
        mask |= 1 << octant;
        nodes[known++] = child;
      }
      this.points += node.numPoints;
      this.write(index, node, mask | (first << 8));
    }
    nodes.length = count;
  }

  private write(index: number, node: GeometryNode, children: number): void {
    const {
      words,
      floats,
      corners,
      cloud: { origin, placeOf, radiusOf },
    } = this;
    const { min, max } = node.boundingBox;
    const { start, step } = placeOf(node) ?? NOWHERE;
    const at = index * NODE_WORDS;
    floats[at] = step[0]!;
    floats[at + 1] = step[1]!;
    floats[at + 2] = step[2]!;
    floats[at + 3] = max.x - min.x;
    floats[at + 4] = start[0]!;
    floats[at + 5] = start[1]!;
    floats[at + 6] = start[2]!;
    floats[at + 7] = radiusOf(node);
    words[at + 8] = children;
    corners[index * 3] = origin.x + min.x + start[0]!;
    corners[index * 3 + 1] = origin.y + min.y + start[1]!;
    corners[index * 3 + 2] = origin.z + min.z + start[2]!;
  }

  private makeRoom(count: number): void {
    if (count * 3 <= this.corners.length) return;
    const room = Math.max(1024, 2 ** Math.ceil(Math.log2(count)));
    this.words = new Uint32Array(room * NODE_WORDS);
    this.floats = new Float32Array(this.words.buffer);
    this.corners = new Float64Array(room * 3);
  }
}
