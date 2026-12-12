import * as THREE from "three";
import type { Seen } from "./pickPoint.js";

/** Points looked at in each node that can have the nearest. */
const SAMPLE = 150;
const eye = new THREE.Vector3();
const toCloud = new THREE.Matrix4();

/**
 * About how far the nearest of the drawn points is, or Infinity with none. A
 * part of the points of each node around is enough: where the camera is close to
 * something, there are nodes as small as that distance. `last` is the point found
 * the time before, in the cloud's coordinates, and becomes the new one: few nodes
 * can have one that is nearer than that.
 */
export function distanceToNearest(
  { drawn, cloud }: Seen,
  from: THREE.Vector3,
  last: THREE.Vector3,
): number {
  if (drawn.length === 0) return Infinity;
  eye.copy(from).applyMatrix4(toCloud.copy(cloud.matrixWorld).invert());
  let nearest = Number.isFinite(last.x)
    ? last.distanceToSquared(eye)
    : Infinity;
  for (const { sceneNode, boundingBox } of drawn) {
    const positions = sceneNode.geometry?.getAttribute("position")?.array;
    if (!positions || boundingBox.distanceToPoint(eye) ** 2 >= nearest)
      continue;
    const eyeX = eye.x - boundingBox.min.x;
    const eyeY = eye.y - boundingBox.min.y;
    const eyeZ = eye.z - boundingBox.min.z;
    const step = 3 * Math.max(1, Math.floor(positions.length / 3 / SAMPLE));
    for (let i = 0; i < positions.length; i += step) {
      const x = positions[i]! - eyeX;
      const y = positions[i + 1]! - eyeY;
      const z = positions[i + 2]! - eyeZ;
      const squared = x * x + y * y + z * z;
      if (squared >= nearest) continue;
      nearest = squared;
      last.set(x, y, z).add(eye);
    }
  }
  return Math.sqrt(nearest);
}
