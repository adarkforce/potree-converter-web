import * as THREE from "three";
import { frustumOf } from "../camera/projection.js";
import type { GeometryNode, NodeTree } from "./nodeTree.js";

export type ChoiceLimits = {
  readonly points: number;
  /** A node whose points are closer than this on screen, in pixels, adds nothing that can be seen. */
  readonly leastSpacing: number;
  /** Half the picture's height, in pixels. */
  readonly half: number;
  /**
   * What is drawn now counts this many times as large: without it, nodes at the edge would come and go with each
   * small move. A node comes in at `leastSpacing` and leaves below `leastSpacing / faithfulness`, moving or not; when
   * the limit is reached, an unloaded rival takes its place only when this many times as large. So what is chosen
   * at rest depends on the way the camera came there, the usual price of keeping what is drawn.
   */
  readonly faithfulness: number;
};

/** The next call of `choose` changes it. */
export type Choice = {
  /** With every node above them, the largest on screen first. */
  readonly nodes: readonly GeometryNode[];
  readonly points: number;
  /** The view would show more, and the limit does not allow it. */
  readonly full: boolean;
};

/**
 * The nodes that a view needs, the largest on screen first, as far as they are
 * known. It runs whenever the camera has moved or a node has arrived, with up to
 * tens of thousands of nodes, so it makes no objects and keeps its arrays.
 */
export class NodeChooser {
  private readonly frustum = new THREE.Frustum();
  private readonly matrix = new THREE.Matrix4();
  private readonly planes = new Float64Array(24);
  private readonly eye = new THREE.Vector3();
  private readonly choice = {
    nodes: [] as GeometryNode[],
    points: 0,
    full: false,
  };
  /** The first `waiting` of both. */
  private readonly heap: GeometryNode[] = [];
  private sizes = new Float64Array(1024);
  private waiting = 0;
  /** Of `heap`, at most in this choice. */
  private used = 0;

  constructor(
    private readonly tree: NodeTree,
    private readonly cloud: THREE.Object3D,
  ) {}

  choose(
    camera: THREE.PerspectiveCamera,
    limits: ChoiceLimits,
    isDrawn: (node: GeometryNode) => boolean,
    take: (node: GeometryNode) => void,
  ): Choice {
    frustumOf(camera, this.cloud, this.frustum, this.matrix);
    this.frustum.planes.forEach(writePlane, this.planes);
    const eye = this.cloud.worldToLocal(this.eye.copy(camera.position));
    const scale =
      limits.half / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const { choice } = this;
    let count = 0;
    choice.points = 0;
    choice.full = false;
    this.waiting = 0;
    const { root } = this.tree;
    root.guess = root.measured > 0 ? root.measured : root.spacing;
    this.add(root, Infinity);
    while (this.waiting > 0) {
      const node = this.takeLargest();
      if (choice.points + node.numPoints > limits.points && count > 0) {
        choice.full = true;
        break;
      }
      choice.points += node.numPoints;
      choice.nodes[count++] = node;
      take(node); // its children can become known by it
      for (const child of node.children) {
        if (child === null || !this.isInPicture(child.boundingBox)) continue;
        const { min, max } = child.boundingBox;
        const half = (max.x - min.x) / 2;
        const x = min.x + half - eye.x;
        const y = min.y + half - eye.y;
        const z = min.z + half - eye.z;
        // To the sphere around the box: its nearest points are the ones that would lie too far apart.
        const distance = Math.sqrt(x * x + y * y + z * z) - half * Math.sqrt(3);
        // Measured where it can be: a child has points about half as far apart as the node above it, with those above it.
        const spacing = (child.guess =
          child.measured > 0 ? child.measured : node.guess / 2);
        const size =
          distance <= 0
            ? Infinity
            : (spacing / distance) *
              scale *
              (isDrawn(child) ? limits.faithfulness : 1);
        if (size >= limits.leastSpacing)
          this.add(child, size === Infinity ? 1e30 * spacing : size);
      }
    }
    choice.nodes.length = count;
    // Nodes that have been given up would stay in memory.
    this.heap.fill(this.tree.root, 0, this.used);
    this.used = 0;
    return choice;
  }

  private isInPicture({ min, max }: THREE.Box3): boolean {
    const { planes } = this;
    for (let i = 0; i < 24; i += 4) {
      const a = planes[i]!;
      const b = planes[i + 1]!;
      const c = planes[i + 2]!;
      if (
        a * (a > 0 ? max.x : min.x) +
          b * (b > 0 ? max.y : min.y) +
          c * (c > 0 ? max.z : min.z) +
          planes[i + 3]! <
        0
      )
        return false;
    }
    return true;
  }

  private add(node: GeometryNode, size: number): void {
    if (this.waiting === this.sizes.length) {
      const larger = new Float64Array(this.waiting * 2);
      larger.set(this.sizes);
      this.sizes = larger;
    }
    const { heap, sizes } = this;
    let at = this.waiting++;
    while (at > 0) {
      const above = (at - 1) >> 1;
      if (sizes[above]! >= size) break;
      heap[at] = heap[above]!;
      sizes[at] = sizes[above]!;
      at = above;
    }
    heap[at] = node;
    sizes[at] = size;
    if (this.waiting > this.used) this.used = this.waiting;
  }

  private takeLargest(): GeometryNode {
    const { heap, sizes } = this;
    const largest = heap[0]!;
    const waiting = --this.waiting;
    const node = heap[waiting]!;
    const size = sizes[waiting]!;
    if (waiting === 0) return largest;
    let at = 0;
    for (;;) {
      const left = 2 * at + 1;
      if (left >= waiting) break;
      const below =
        left + 1 < waiting && sizes[left + 1]! > sizes[left]! ? left + 1 : left;
      if (sizes[below]! <= size) break;
      heap[at] = heap[below]!;
      sizes[at] = sizes[below]!;
      at = below;
    }
    heap[at] = node;
    sizes[at] = size;
    return largest;
  }
}

function writePlane(
  this: Float64Array,
  { normal, constant }: THREE.Plane,
  i: number,
): void {
  this[i * 4] = normal.x;
  this[i * 4 + 1] = normal.y;
  this[i * 4 + 2] = normal.z;
  this[i * 4 + 3] = constant;
}
