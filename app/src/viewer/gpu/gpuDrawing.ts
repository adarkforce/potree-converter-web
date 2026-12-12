import * as THREE from "three";
import type { PointCloudOctree } from "potree-core";
import { NodeChooser, type Choice } from "../nodes/nodeChooser.js";
import type { Drawing, DrawnNode, View } from "../backends/drawing.js";
import type { GpuPoints } from "./gpuPoints.js";
import type { GpuRenderer } from "./gpuRenderer.js";
import { DrawnTable } from "./drawnTable.js";
import { bytesOf, sampleGeometry } from "../nodes/nodeGeometry.js";
import type { NodeLoader } from "../nodes/nodeLoader.js";
import type { NodeMemory } from "../nodes/nodeMemory.js";
import type { Loaded } from "../nodes/nodePoints.js";
import type { GeometryNode, NodeTree } from "../nodes/nodeTree.js";
import type { PointSpacing } from "../appearance/pointSpacing.js";

/**
 * Of a node's points with those above it, as measured, in pixels of the canvas. Closer together they only hide each
 * other: each pixel keeps one point. Rotterdam from 1,200 m, 3200 × 1900: 36 million points instead of 50, and the
 * same picture as far as two pictures of equal density are (`docs/performance.md`, "Points worth their download").
 */
const LEAST_SPACING = 0.6;
/** At rest too: stopping takes nothing away from the picture that the person is about to look at. */
const FAITHFULNESS = 1.2;
const NOTHING: Choice = { nodes: [], points: 0, full: false };
/** The camera's two matrices, the points allowed, whether it moves, the height of the picture, whether there is somewhere that it flies to, and whether it looks ahead. */
const VIEW_NUMBERS = 16 + 16 + 5;

type Parts = {
  readonly gpu: GpuRenderer;
  readonly cloud: PointCloudOctree;
  readonly tree: NodeTree;
  readonly memory: NodeMemory;
  readonly loader: NodeLoader;
  readonly coloured: boolean;
  readonly spacing: PointSpacing;
  readonly mostBytes: number;
};

/** Draws with WebGPU. The choice of the nodes is ours, and only made again when the camera has moved or something has arrived. */
export class GpuDrawing implements Drawing {
  readonly points: GpuPoints;
  private readonly chooser: NodeChooser;
  private choice = NOTHING;
  /** Those on screen, the largest first, and room for the next ones. A node is among them when its `shownIn` is this round. */
  private here: GeometryNode[] = [];
  private next: GeometryNode[] = [];
  private round = 1;
  private readonly table: DrawnTable;
  private isListed = false;
  /** Of what is listed. It counts only when the table has no room for all of them. */
  private isInOrder = false;
  private readonly madeFor = new Float64Array(VIEW_NUMBERS);
  private readonly limits = {
    points: 0,
    leastSpacing: LEAST_SPACING,
    half: 0,
    faithfulness: FAITHFULNESS,
  };
  private stale = true;
  /** Where the camera flies to, when its nodes were last chosen, and whether something has arrived since. */
  private readonly destinationAt = new Float64Array(16);
  private destinationStale = true;
  /** Its nodes, the largest first: asked for in every frame of the flight, or the loader would give them up. */
  private readonly ahead: GeometryNode[] = [];
  private readonly enqueue: (node: GeometryNode) => void;
  /**
   * While it looks ahead, for where the camera is: a node whose parent is there fills a hole in this picture, and is asked
   * for after those of the picture ahead. One deeper only becomes known: a guess that was wrong costs one level, not the
   * line that the picture ahead needs.
   */
  private readonly wantNow: (node: GeometryNode) => void;
  /** What is there of it is not dropped just before the camera comes. */
  private readonly wantAhead: (node: GeometryNode) => void;
  private readonly isShown = (node: GeometryNode) =>
    node.shownIn === this.round;
  private readonly isNever = () => false;

  constructor(private readonly parts: Parts) {
    const { gpu, tree, cloud, spacing, loader } = parts;
    this.points = gpu.holdPoints(parts.coloured, parts.mostBytes);
    this.chooser = new NodeChooser(tree, cloud);
    this.table = new DrawnTable({
      origin: cloud.position,
      placeOf: (node) => this.points.placeOf(node),
      radiusOf: (node) => spacing.radiusOf(node),
    });
    this.enqueue = (node) => loader.enqueue(node);
    this.wantNow = (node) =>
      node.parent === null || node.parent.loaded
        ? loader.enqueue(node)
        : loader.markSeen(node);
    this.wantAhead = (node) =>
      node.loaded ? parts.memory.keep(node) : loader.enqueue(node);
  }

  get drawn(): readonly DrawnNode[] {
    return this.here as readonly unknown[] as readonly DrawnNode[]; // loaded, so with their `sceneNode`
  }

  choose(view: View): { readonly full: boolean } {
    const { tree, loader, memory, gpu } = this.parts;
    if (this.isSame(view) && !this.stale) return this.choice;
    this.stale = false;
    this.limits.points = Math.max(view.points, tree.root.numPoints);
    this.limits.half = gpu.canvas.height / 2;
    this.lookAhead(view.destination);
    // Loaded for where the camera will be when they arrive, drawn for where it is.
    if (view.ahead)
      this.chooser.choose(
        view.ahead,
        this.limits,
        this.isShown,
        this.wantAhead,
      );
    this.choice = this.chooser.choose(
      view.camera,
      this.limits,
      this.isShown,
      view.ahead ? this.wantNow : this.enqueue,
    );
    loader.loadQueued();
    // At rest also when nothing has changed: where the camera stops becomes a place to keep.
    if (this.show(this.choice.nodes) || !view.moving)
      for (const node of this.here) memory.touch(node);
    memory.freeMemory(); // also when nothing has changed: the limit may be another one
    return this.choice;
  }

  /** Those that are there, each with the one above it. False when they are the ones of before, in whatever order. */
  private show(nodes: readonly GeometryNode[]): boolean {
    const before = this.round;
    const round = ++this.round;
    let count = 0;
    let known = 0;
    let inOrder = true;
    for (const node of nodes) {
      if (
        !node.loaded ||
        (node.parent !== null && node.parent.shownIn !== round)
      )
        continue;
      if (node.shownIn === before) known++;
      node.shownIn = round;
      if (node !== this.here[count]) inOrder = false;
      this.next[count++] = node;
    }
    const isSame = count === known && count === this.here.length;
    if (isSame && inOrder) return false;
    this.next.length = count;
    [this.here, this.next] = [this.next, this.here];
    this.next.fill(this.parts.tree.root); // or what is dropped would stay in memory
    this.isInOrder = false;
    if (!isSame) this.isListed = false;
    return !isSame;
  }

  /** Whether the last choice was made for this view. The next one will be. */
  private isSame({
    camera,
    ahead,
    destination,
    points,
    moving,
  }: View): boolean {
    let changes = 0;
    for (let i = 0; i < 16; i++)
      changes +=
        this.note(i, camera.matrixWorld.elements[i]!) +
        this.note(16 + i, camera.projectionMatrix.elements[i]!);
    changes +=
      this.note(32, points) +
      this.note(33, moving ? 1 : 0) +
      this.note(34, this.parts.gpu.canvas.height) +
      this.note(35, destination ? 1 : 0);
    // Where it will be is new whenever where it is is new, but for when it begins or stops to move.
    changes += this.note(36, ahead ? 1 : 0);
    return changes === 0;
  }

  private lookAhead(destination: THREE.PerspectiveCamera | null): void {
    const {
      ahead,
      parts: { memory },
    } = this;
    if (!destination) {
      ahead.fill(this.parts.tree.root); // or what is dropped would stay in memory
      ahead.length = 0;
      this.destinationStale = true; // the next flight may go to the same place
      return;
    }
    if (this.isNewDestination(destination)) {
      const { nodes } = this.chooser.choose(
        destination,
        this.limits,
        this.isNever,
        this.enqueue,
      );
      for (let i = 0; i < nodes.length; i++) ahead[i] = nodes[i]!;
      ahead.length = nodes.length;
    } else for (const node of ahead) this.enqueue(node);
    for (const node of ahead) if (node.loaded) memory.keep(node);
  }

  /** The camera flies to the same place in every frame of a flight: its nodes are chosen again only when that changes or something has arrived. */
  private isNewDestination({
    matrixWorld: { elements },
  }: THREE.PerspectiveCamera): boolean {
    let changes = this.destinationStale ? 1 : 0;
    for (let i = 0; i < 16; i++) {
      if (this.destinationAt[i] === elements[i]) continue;
      this.destinationAt[i] = elements[i]!;
      changes++;
    }
    this.destinationStale = false;
    return changes > 0;
  }

  /** 1 for a number that is another one than before. */
  private note(at: number, value: number): 0 | 1 {
    if (this.madeFor[at] === value) return 0;
    this.madeFor[at] = value;
    return 1;
  }

  /** What to draw, up to a number of points: the largest nodes on screen. */
  tableFor(most: number): DrawnTable | null {
    const { here, table } = this;
    if (here.length === 0) return null;
    let points = 0;
    let count = 0;
    while (
      count < here.length &&
      (count === 0 || points + here[count]!.numPoints <= most)
    )
      points += here[count++]!.numPoints;
    if (
      !this.isListed ||
      table.nodes.length !== count ||
      (count < here.length && !this.isInOrder)
    ) {
      table.fill(here, count);
      this.isListed = this.isInOrder = true;
    }
    return table;
  }

  add(node: GeometryNode, loaded: Loaded): number | null {
    const { coloured, spacing, cloud, tree } = this.parts;
    const { points } = loaded;
    if (!this.points.add(node, loaded)) return null;
    node.oneTimeDisposeHandlers.push(() => {
      this.points.remove(node);
      delete node.sceneNode; // its sample, and what was measured of it
    });
    node.geometry = sampleGeometry(loaded, coloured, node === tree.root);
    spacing.add(node, loaded.pieces);
    node.loaded = true;
    node.numPoints = points;
    node.sceneNode = {
      geometry: node.geometry,
      matrixWorld: new THREE.Matrix4().setPosition(
        node.boundingBox.min.clone().add(cloud.position),
      ),
    };
    this.stale = this.destinationStale = true;
    return bytesOf(node.geometry, false) + this.points.bytesOf(points);
  }

  changed(): void {
    this.stale = this.destinationStale = true;
  }

  close(): void {
    this.points.destroy();
  }
}
