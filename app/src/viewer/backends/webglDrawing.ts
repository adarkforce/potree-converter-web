import type * as THREE from "three";
import {
  PointCloudMaterial,
  type PointCloudOctree,
  type Potree,
} from "potree-core";
import type { Drawing, DrawnNode, View } from "./drawing.js";
import { nodesFor } from "../nodes/prefetch.js";
import { bytesOf, geometryOf } from "../nodes/nodeGeometry.js";
import type { NodeLoader } from "../nodes/nodeLoader.js";
import type { NodeMemory } from "../nodes/nodeMemory.js";
import type { Loaded } from "../nodes/nodePoints.js";
import type { GeometryNode, NodeTree } from "../nodes/nodeTree.js";
import type { PointSpacing } from "../appearance/pointSpacing.js";

type TreeNode = PointCloudOctree["visibleNodes"][number];
/** What this file changes in potree-core, which its types do not tell. */
type InsideCloud = {
  toTreeNode(node: GeometryNode, parent?: TreeNode | null): TreeNode;
};
type InsidePotree = {
  lru: unknown;
  shouldClip(cloud: PointCloudOctree, box: THREE.Box3): boolean;
};

/** Nodes smaller than this on screen are left out, whatever the number of points allows. */
const MIN_NODE_PIXELS = 24;
/** potree-core's shader finds the nodes in a texture with room for 2048. Each one is a draw call too. */
const MOST_NODES = 2000;
const LEAST_NODES = 250;
const POINTS_PER_NODE = 1000;

type Parts = {
  readonly potree: Potree;
  readonly cloud: PointCloudOctree;
  readonly tree: NodeTree;
  readonly memory: NodeMemory;
  readonly loader: NodeLoader;
  readonly coloured: boolean;
  readonly spacing: PointSpacing;
  readonly renderer: THREE.WebGLRenderer;
};

/** potree-core chooses the nodes and draws them with WebGL: wherever there is no WebGPU. */
export class WebglDrawing implements Drawing {
  private readonly drawnAs = new WeakMap<GeometryNode, TreeNode>();
  private considered = 0;
  private pointsConsidered = 0;
  private mostNodes = MOST_NODES;

  constructor(private readonly parts: Parts) {
    const { potree, memory, loader, tree } = parts;
    parts.cloud.minNodePixelSize = MIN_NODE_PIXELS;
    const cloud = parts.cloud as unknown as InsideCloud;
    const inside = potree as unknown as InsidePotree;
    inside.lru = memory;
    // It is asked about each node in the picture, the largest on screen first, also about those below one that is not there yet.
    inside.shouldClip = (_, box) => {
      if (++this.considered > this.mostNodes) return true;
      const node = tree.nodeAt(box);
      this.pointsConsidered += node?.numPoints ?? 0;
      if (node && this.pointsConsidered <= potree.pointBudget)
        loader.enqueue(node);
      return false;
    };
    const toTreeNode = cloud.toTreeNode.bind(cloud);
    cloud.toTreeNode = (node, parent) => {
      const drawn = toTreeNode(node, parent);
      // Its own looks for the node's place in the list of all nodes, for each node, which only its picker needs.
      drawn.sceneNode.onBeforeRender = PointCloudMaterial.makeOnBeforeRender(
        parts.cloud,
        drawn,
        0,
      );
      this.drawnAs.set(node, drawn);
      node.oneTimeDisposeHandlers.push(() => this.drawnAs.delete(node));
      return drawn;
    };
  }

  get drawn(): readonly DrawnNode[] {
    return this.parts.cloud.visibleNodes as unknown as readonly DrawnNode[];
  }

  /** potree-core asks for the nodes of the camera of now, also while it moves: only where a flight goes is foreseen. */
  choose({ camera, destination, points }: View): { readonly full: boolean } {
    const { potree, cloud, tree, loader, renderer } = this.parts;
    if (destination) {
      const half = renderer.domElement.height / 2;
      for (const node of nodesFor(destination, tree, cloud, {
        points,
        nodes: this.mostNodes,
        leastPixels: MIN_NODE_PIXELS,
        half,
      })) {
        if (node.loaded) this.parts.memory.keep(node);
        else loader.enqueue(node);
      }
    }
    this.mostNodes = Math.min(
      MOST_NODES,
      Math.max(LEAST_NODES, Math.round(points / POINTS_PER_NODE)),
    );
    this.considered = 0;
    this.pointsConsidered = 0;
    // Without the first node there would be no picture at all.
    potree.pointBudget = Math.max(points, tree.root.numPoints);
    const { visibleNodes } = potree.updatePointClouds(
      [cloud],
      camera,
      renderer,
    );
    loader.loadQueued();
    // What is only on its way says nothing about what this device can draw.
    return {
      full:
        visibleNodes.reduce((sum, { numPoints }) => sum + numPoints, 0) >
          points * 0.9 || visibleNodes.length >= this.mostNodes * 0.9,
    };
  }

  add(node: GeometryNode, loaded: Loaded): number {
    const { coloured, spacing, tree, cloud } = this.parts;
    node.geometry = geometryOf(loaded, coloured);
    spacing.add(node, loaded.pieces);
    const bytes = bytesOf(node.geometry);
    const parent = node.parent && this.drawnAs.get(node.parent);
    node.loaded = true;
    node.numPoints = loaded.points;
    if (node === tree.root || parent)
      (cloud as unknown as InsideCloud).toTreeNode(node, parent ?? null);
    return bytes;
  }

  changed(): void {}
  close(): void {}
}
