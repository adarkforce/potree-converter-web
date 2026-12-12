import type { PerspectiveCamera } from "three";
import type { PointCloudOctree } from "potree-core";
import type { PointSpacing } from "./pointSpacing.js";

type Node = Pick<
  PointCloudOctree["visibleNodes"][number],
  "name" | "boundingBox"
>;

type Settings = {
  readonly camera: Pick<PerspectiveCamera, "fov">;
  /** Of the picture, in CSS pixels. */
  readonly height: number;
  readonly pixelRatio: number;
  readonly spacing: Pick<PointSpacing, "radii" | "largest">;
  /** Of the material, as potree-core's shader reads them: a factor, and limits in pixels of the screen. */
  readonly size: number;
  readonly minSize: number;
  readonly maxSize: number;
};

/**
 * How large each point is drawn. It repeats the vertex shader for adaptive
 * sizes: a disc closes the gap to the next point of the finest node that is
 * drawn at its place.
 */
export class PointDiscs {
  /** Height of a CSS pixel at a distance of 1. */
  readonly pixelAtOne: number;
  readonly minRadiusAtOne: number;
  readonly maxRadiusAtOne: number;

  constructor(private readonly settings: Settings) {
    this.pixelAtOne =
      (2 * Math.tan((settings.camera.fov * Math.PI) / 360)) / settings.height;
    this.minRadiusAtOne =
      (settings.minSize / 2 / settings.pixelRatio) * this.pixelAtOne;
    this.maxRadiusAtOne =
      (settings.maxSize / 2 / settings.pixelRatio) * this.pixelAtOne;
  }

  /** No disc of a point of this node is larger at this depth. */
  largestRadius(name: string, depth: number): number {
    return this.limited(this.settings.spacing.largest.get(name) ?? 0, depth);
  }

  private limited(radiusAtSize1: number, depth: number): number {
    const radius = this.settings.size * radiusAtSize1;
    return Math.min(
      Math.max(radius, this.minRadiusAtOne * depth),
      this.maxRadiusAtOne * depth,
    );
  }

  /** The radius of the disc of a point of `node`, at these coordinates of the node. */
  radius(node: Node, x: number, y: number, z: number, depth: number): number {
    const { radii } = this.settings.spacing;
    const { min, max } = node.boundingBox;
    let half = (max.x - min.x) / 2;
    let { name } = node;
    let [restX, restY, restZ] = [x, y, z];
    for (;;) {
      const [highX, highY, highZ] = [
        restX >= half,
        restY >= half,
        restZ >= half,
      ];
      const child = `${name}${(highX ? 4 : 0) + (highY ? 2 : 0) + (highZ ? 1 : 0)}`;
      if (!radii.has(child)) return this.limited(radii.get(name) ?? 0, depth);
      name = child;
      if (highX) restX -= half;
      if (highY) restY -= half;
      if (highZ) restZ -= half;
      half /= 2;
    }
  }
}
