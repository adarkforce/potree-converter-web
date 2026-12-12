import * as THREE from "three";
import type { DrawnNode } from "../backends/drawing.js";
import type { PointDiscs } from "../appearance/pointDiscs.js";

/** How far from the cursor, in CSS pixels, a point may be and still be the one meant when its disc is smaller. */
export const TOLERANCE_PX = 6;
/** Points this many radii behind the nearest one still belong to the same surface. */
export const SAME_SURFACE = 4;

/** The nodes on screen, and the cloud that their boxes are placed in. */
export type Seen = {
  readonly drawn: readonly DrawnNode[];
  readonly cloud: { readonly matrixWorld: THREE.Matrix4 };
};
type Candidate = {
  readonly depth: number;
  readonly reach: number;
  readonly offAxis: number;
  readonly point: THREE.Vector3;
  readonly box: THREE.Box3;
};
/** A point as it is drawn, in the scene, and the box of the node it is in: its exact place is in that node's source. */
export type Picked = {
  readonly point: THREE.Vector3;
  readonly box: THREE.Box3 | null;
};

const sphere = new THREE.Sphere();
const localRay = new THREE.Ray();
const toLocal = new THREE.Matrix4();

/**
 * For WebGL. The point closest to the ray on the nearest surface it meets, or null when no
 * disc is drawn within a few pixels of it. It tests the points of the loaded
 * nodes that the ray crosses, in each node's own coordinates: there can be
 * millions, and this runs on the page's thread when a drag starts. With WebGPU
 * the GPU does the same: see gpu/pickShader.ts.
 *
 * potree-core's own picker returns the point whose disc is on top. Discs overlap,
 * so that point can be a metre from the cursor, which is too far for measuring.
 */
export function pickPoint(
  { drawn, cloud }: Seen,
  ray: THREE.Ray,
  discs: PointDiscs,
): Picked | null {
  const tolerance = TOLERANCE_PX * discs.pixelAtOne;
  let nearest: Candidate | null = null;
  const candidates: Candidate[] = [];

  for (const node of drawn) {
    const { sceneNode } = node;
    const positions = sceneNode?.geometry.getAttribute("position")?.array;
    if (!positions) continue;
    sphere.copy(node.boundingSphere).applyMatrix4(cloud.matrixWorld);
    const farSide = sphere.center.distanceTo(ray.origin) + sphere.radius;
    sphere.radius += Math.max(
      farSide * tolerance,
      discs.largestRadius(node.name, farSide),
    );
    if (!ray.intersectsSphere(sphere)) continue;

    // Nodes are moved and never scaled, so lengths are the same in their coordinates.
    const { origin, direction } = localRay
      .copy(ray)
      .applyMatrix4(toLocal.copy(sceneNode.matrixWorld).invert());
    const { x: originX, y: originY, z: originZ } = origin;
    const { x: directionX, y: directionY, z: directionZ } = direction;
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i]! - originX;
      const y = positions[i + 1]! - originY;
      const z = positions[i + 2]! - originZ;
      const depth = x * directionX + y * directionY + z * directionZ;
      if (depth <= 0 || (nearest && depth > nearest.depth + nearest.reach))
        continue;
      const offAxisSquared = x * x + y * y + z * z - depth * depth;
      const loose = Math.max(
        tolerance * depth,
        discs.largestRadius(node.name, depth),
      );
      if (offAxisSquared > loose * loose) continue;
      // Where finer nodes are drawn too, the discs of this one are smaller.
      const radius = Math.max(
        tolerance * depth,
        discs.radius(
          node,
          positions[i]!,
          positions[i + 1]!,
          positions[i + 2]!,
          depth,
        ),
      );
      if (offAxisSquared > radius * radius) continue;
      const candidate = {
        depth,
        reach: SAME_SURFACE * radius,
        offAxis: Math.sqrt(Math.max(0, offAxisSquared)) / depth,
        point: new THREE.Vector3()
          .fromArray(positions, i)
          .applyMatrix4(sceneNode.matrixWorld),
        box: node.boundingBox,
      };
      candidates.push(candidate);
      if (!nearest || depth < nearest.depth) nearest = candidate;
    }
  }
  if (!nearest) return null;
  const behind = nearest.depth + nearest.reach;
  return candidates
    .filter(({ depth }) => depth <= behind)
    .reduce((best, candidate) =>
      candidate.offAxis < best.offAxis ? candidate : best,
    );
}
