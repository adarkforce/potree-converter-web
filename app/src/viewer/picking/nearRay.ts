/**
 * A pick's ray, in the coordinates of the cloud's boxes, and how far from it a point may be and still be picked:
 * `slope` times its depth, as the pick shader allows (gpu/pickShader.ts: the largest of tolerance, least and most radius).
 * Potree 1 picks the same way, among the visible nodes that the ray crosses (`nodesOnRay`).
 */
export type NearRay = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  readonly slope: number;
};

type Box = {
  readonly min: { readonly x: number; readonly y: number; readonly z: number };
  readonly max: { readonly x: number; readonly y: number; readonly z: number };
};

/**
 * Whether a point of the box can be picked by the ray: the box widened by `slope` times the distance to its farthest corner,
 * which no point in it is beyond, is crossed ahead of the camera. Never false for a box that has such a point; only numbers, nothing allocated.
 */
export function isNearRay({ min, max }: Box, ray: NearRay): boolean {
  const { x, y, z, slope } = ray;
  const farX = Math.max(Math.abs(min.x - x), Math.abs(max.x - x));
  const farY = Math.max(Math.abs(min.y - y), Math.abs(max.y - y));
  const farZ = Math.max(Math.abs(min.z - z), Math.abs(max.z - z));
  const pad = slope * Math.sqrt(farX * farX + farY * farY + farZ * farZ);
  let from = 0;
  let to = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const origin = axis === 0 ? x : axis === 1 ? y : z;
    const direction = axis === 0 ? ray.dx : axis === 1 ? ray.dy : ray.dz;
    const low = (axis === 0 ? min.x : axis === 1 ? min.y : min.z) - pad;
    const high = (axis === 0 ? max.x : axis === 1 ? max.y : max.z) + pad;
    if (direction === 0) {
      if (origin < low || origin > high) return false;
      continue;
    }
    const a = (low - origin) / direction;
    const b = (high - origin) / direction;
    from = Math.max(from, Math.min(a, b));
    to = Math.min(to, Math.max(a, b));
    if (from > to) return false;
  }
  return true;
}
