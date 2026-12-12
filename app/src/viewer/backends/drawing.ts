import type * as THREE from "three";
import type { PointCloudOctree } from "potree-core";
import type { Loaded } from "../nodes/nodePoints.js";
import type { GeometryNode } from "../nodes/nodeTree.js";

/** A node on screen, as far as both ways of drawing know it. The geometry has all of its places with WebGL, and a sample with WebGPU. */
export type DrawnNode = Pick<
  PointCloudOctree["visibleNodes"][number],
  "name" | "level" | "numPoints" | "boundingBox" | "boundingSphere"
> & {
  readonly sceneNode: {
    readonly geometry: THREE.BufferGeometry;
    readonly matrixWorld: THREE.Matrix4;
  };
};

export type View = {
  readonly camera: THREE.PerspectiveCamera;
  /** Where the camera flies to. What that place needs comes first. */
  readonly destination: THREE.PerspectiveCamera | null;
  /** Where the camera will be when what is asked for now arrives, while it moves: nodes are loaded for it. */
  readonly ahead: THREE.PerspectiveCamera | null;
  /** The most points on screen. */
  readonly points: number;
  readonly moving: boolean;
};

/** Chooses the nodes of a view among those that are there, and draws them. */
export interface Drawing {
  readonly drawn: readonly DrawnNode[];
  /** Asks for the nodes that the view needs. `full`: it needs more than it may have. */
  choose(view: View): { readonly full: boolean };
  /** A node has arrived. Returns the bytes it takes, in the page and on the GPU, or null when there is no room. */
  add(node: GeometryNode, loaded: Loaded): number | null;
  /** Something has come that can change the choice. */
  changed(): void;
  close(): void;
}
