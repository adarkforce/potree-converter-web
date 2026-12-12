import { octantOffset } from "potree-converter-web/internal/hierarchy";
import * as THREE from "three";
import type { PointCloudOctree } from "potree-core";
import { HierarchyPiece, type NodeRecord } from "./hierarchyPiece.js";

/** A node of the octree as potree-core keeps it, drawn or not. */
export type GeometryNode = {
  readonly name: string;
  readonly index: number;
  readonly boundingBox: THREE.Box3;
  readonly children: (GeometryNode | null)[];
  level: number;
  spacing: number;
  parent: GeometryNode | null;
  numPoints: number;
  geometry: THREE.BufferGeometry | null;
  loaded: boolean;
  readonly oneTimeDisposeHandlers: (() => void)[];
  /** The last round in which the view wanted it, in which it was shown and in which it was in the table of the GPU: sets of nodes that are new in each frame, without making any. */
  wantedIn: number;
  /** The loader's round in which a view had it, without asking for it. */
  knownIn: number;
  shownIn: number;
  listedIn: number;
  /** Of its points and those above it, as measured once it has been here, in the scene's units; 0 before. The octree's own spacing is a guess, 0.5 to 1.7 times it in a country. */
  measured: number;
  /** The same, or a guess from the nearest node above it that has been here: set by the choice of nodes for those it looks at. */
  guess: number;
  /** With WebGPU, once it is loaded: what the page has of its points. */
  sceneNode?: {
    readonly geometry: THREE.BufferGeometry;
    readonly matrixWorld: THREE.Matrix4;
  };
  dispose(): void;
};
type Known = { readonly piece: HierarchyPiece; readonly record: number };
type Inside = {
  readonly root: GeometryNode;
  readonly loader: {
    readonly metadata: {
      readonly hierarchy: {
        readonly firstChunkSize: number;
        readonly depth?: number;
      };
    };
  };
};

/**
 * The part of the octree that is known: the nodes in memory or on their way, and
 * the children of both.
 * potree-core makes an object of every node that hierarchy.bin describes and
 * keeps them all, which grows for as long as somebody explores a large cloud.
 */
export class NodeTree {
  readonly root: GeometryNode;
  /** Below the root. */
  readonly levels: number;
  private readonly records = new WeakMap<GeometryNode, Known>();
  /** The nodes whose children are known. */
  private readonly opened = new WeakMap<GeometryNode, Known>();
  private readonly byBox = new WeakMap<THREE.Box3, GeometryNode>();
  private readonly first: NodeRecord;
  /** Nodes whose points have been here. A country's hierarchy only estimates how many they are. */
  private readonly counted = new WeakSet<GeometryNode>();

  constructor(cloud: PointCloudOctree) {
    const { root, loader } = cloud.pcoGeometry as unknown as Inside;
    this.root = root;
    startFresh(root);
    this.byBox.set(root.boundingBox, root);
    this.levels = loader.metadata.hierarchy.depth ?? 0;
    this.first = {
      continues: true,
      points: 0,
      place: {
        offset: 0n,
        size: BigInt(loader.metadata.hierarchy.firstChunkSize),
      },
      children: [],
    };
  }

  recordOf(node: GeometryNode): NodeRecord {
    const known = this.opened.get(node) ?? this.records.get(node);
    return known ? known.piece.read(known.record) : this.first;
  }

  /** Its points and children are in another piece of the hierarchy, which has not been read. */
  continues(node: GeometryNode): boolean {
    if (this.opened.has(node)) return false;
    const known = this.records.get(node);
    return known === undefined || known.piece.continues(known.record);
  }

  /** The node that this box, the very object, belongs to. */
  nodeAt(box: THREE.Box3): GeometryNode | undefined {
    return this.byBox.get(box);
  }

  /** False for a node that was forgotten while its points were on their way. */
  holds(node: GeometryNode): boolean {
    for (let at = node; at !== this.root; at = at.parent) {
      if (at.parent?.children[at.index] !== at) return false;
      if (at.parent.loaded) return true;
    }
    return true;
  }

  isOpen(node: GeometryNode): boolean {
    return this.opened.has(node);
  }

  /** Adds the node's children. `piece` is its own, when it starts one. */
  open(node: GeometryNode, piece: HierarchyPiece | null): void {
    if (this.isOpen(node)) return;
    const known = piece ? { piece, record: 0 } : this.records.get(node)!;
    this.opened.set(node, known);
    const { children, points } = known.piece.read(known.record);
    if (!this.counted.has(node)) node.numPoints = points;
    for (const child of children) {
      const added = this.childOf(node, child.octant);
      added.numPoints = known.piece.pointsOf(child.record);
      this.records.set(added, { piece: known.piece, record: child.record });
      node.children[child.octant] = added;
    }
  }

  /** This many points have come: no longer an estimate. */
  count(node: GeometryNode, points: number): void {
    node.numPoints = points;
    this.counted.add(node);
  }

  /** Of the piece of the hierarchy that begins with this node, if one does. */
  pieceBytes(node: GeometryNode): number {
    const known = this.opened.get(node);
    return known && known !== this.records.get(node) ? known.piece.bytes : 0;
  }

  /** Forgets everything below a node. */
  close(node: GeometryNode): void {
    node.children.fill(null);
    this.opened.delete(node);
  }

  private childOf(parent: GeometryNode, octant: number): GeometryNode {
    const Node = this.root.constructor as new (
      name: string,
      octree: unknown,
      box: THREE.Box3,
    ) => GeometryNode;
    const { min, max } = parent.boundingBox;
    const half = max.clone().sub(min).multiplyScalar(0.5);
    const [dx, dy, dz] = octantOffset(octant);
    const corner = new THREE.Vector3(dx * half.x, dy * half.y, dz * half.z).add(
      min,
    );
    const child = new Node(
      parent.name + octant,
      (this.root as unknown as { octreeGeometry: unknown }).octreeGeometry,
      new THREE.Box3(corner, corner.clone().add(half)),
    );
    child.level = parent.level + 1;
    child.spacing = parent.spacing / 2;
    child.parent = parent;
    startFresh(child);
    this.byBox.set(child.boundingBox, child);
    return child;
  }
}

/** potree-core's nodes do not have the fields this viewer adds. */
function startFresh(node: GeometryNode): void {
  node.wantedIn = node.knownIn = node.shownIn = node.listedIn = 0;
  node.measured = node.guess = 0;
}
