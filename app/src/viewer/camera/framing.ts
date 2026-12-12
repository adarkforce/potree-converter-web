import * as THREE from "three";

export type StandardView = "start" | "top" | "front" | "side";

/** From where each view looks at the cloud. "top" leans a little, so that up stays defined. */
const DIRECTIONS: Readonly<
  Record<Exclude<StandardView, "start">, THREE.Vector3>
> = {
  top: new THREE.Vector3(0, -0.02, 1),
  front: new THREE.Vector3(0, -1, 0.02),
  side: new THREE.Vector3(1, 0, 0.02),
};

/** How much of the picture the cloud may take up. */
const FILL = 0.9;
/** A steeper cloud than this (rise over run) is looked at from below its slope. */
const SLOPING = 0.15;
const START_TURN = THREE.MathUtils.degToRad(-28);
const START_HEIGHT = 0.75;

export type Stand = {
  readonly target: THREE.Vector3;
  readonly position: THREE.Vector3;
};

/** The closest place from which every one of `points` is in the picture, centred. */
export function standFor(
  view: StandardView,
  points: readonly THREE.Vector3[],
  camera: THREE.PerspectiveCamera,
): Stand {
  const direction =
    view === "start" ? startDirection(points) : DIRECTIONS[view].clone();
  const forward = direction.normalize().negate();
  const right = new THREE.Vector3()
    .crossVectors(forward, camera.up)
    .normalize();
  const up = new THREE.Vector3().crossVectors(right, forward);
  const slope = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * FILL;
  const across = fitAxis(points, right, forward, slope * camera.aspect);
  const upwards = fitAxis(points, up, forward, slope);

  let nearest = Infinity;
  let farthest = -Infinity;
  for (const point of points) {
    const depth = point.dot(forward);
    nearest = Math.min(nearest, depth);
    farthest = Math.max(farthest, depth);
  }
  const depth = Math.min(across.depth, upwards.depth, nearest - 1e-3);
  const position = new THREE.Vector3()
    .addScaledVector(right, across.centre)
    .addScaledVector(up, upwards.centre)
    .addScaledVector(forward, depth);
  return {
    position,
    target: position
      .clone()
      .addScaledVector(forward, (nearest + farthest) / 2 - depth),
  };
}

/** From above, turned a little, and from where the ground rises away: a cliff is seen from its foot. */
function startDirection(points: readonly THREE.Vector3[]): THREE.Vector3 {
  const { x, y } = slopeOf(points);
  const from =
    Math.hypot(x, y) > SLOPING
      ? new THREE.Vector3(-x, -y, 0).normalize()
      : new THREE.Vector3(0, -1, 0);
  return from
    .applyAxisAngle(new THREE.Vector3(0, 0, 1), START_TURN)
    .setZ(START_HEIGHT);
}

/** The plane that fits the points best (least squares), as its rise along x and y. */
function slopeOf(points: readonly THREE.Vector3[]): { x: number; y: number } {
  const mean = points
    .reduce((sum, point) => sum.add(point), new THREE.Vector3())
    .divideScalar(Math.max(points.length, 1));
  let [xx, xy, yy, xz, yz] = [0, 0, 0, 0, 0];
  for (const point of points) {
    const [x, y, z] = [point.x - mean.x, point.y - mean.y, point.z - mean.z];
    xx += x * x;
    xy += x * y;
    yy += y * y;
    xz += x * z;
    yz += y * z;
  }
  const determinant = xx * yy - xy * xy;
  if (determinant <= 1e-9 * xx * yy) return { x: 0, y: 0 };
  return {
    x: (xz * yy - yz * xy) / determinant,
    y: (yz * xx - xz * xy) / determinant,
  };
}

/**
 * Along one side of the picture, a point at offset x and depth z is visible
 * from (centre, depth) when |x - centre| <= slope * (z - depth). This is the
 * deepest place where that holds for every point.
 */
function fitAxis(
  points: readonly THREE.Vector3[],
  axis: THREE.Vector3,
  forward: THREE.Vector3,
  slope: number,
): { centre: number; depth: number } {
  let positive = -Infinity;
  let negative = -Infinity;
  for (const point of points) {
    const x = point.dot(axis);
    const z = point.dot(forward) * slope;
    positive = Math.max(positive, x - z);
    negative = Math.max(negative, -x - z);
  }
  return {
    centre: (positive - negative) / 2,
    depth: -(positive + negative) / (2 * slope),
  };
}

export function cornersOf(box: THREE.Box3): THREE.Vector3[] {
  return Array.from(
    { length: 8 },
    (_, i) =>
      new THREE.Vector3(
        i & 1 ? box.max.x : box.min.x,
        i & 2 ? box.max.y : box.min.y,
        i & 4 ? box.max.z : box.min.z,
      ),
  );
}

const measured = new THREE.Vector3();

/**
 * Near and far planes that hold the box as tightly as the camera allows, which
 * keeps depth precise. `nearest` is about how far the nearest point is: in a
 * cloud as large as a country, a fixed part of its size would cut off the
 * ground in front of the camera.
 */
export function fitClipping(
  camera: THREE.PerspectiveCamera,
  box: THREE.Box3,
  nearest: number,
): void {
  const diagonal = Math.max(box.getSize(measured).length(), 1e-3);
  const toBox = box.distanceToPoint(camera.position);
  const toCentre = box.getCenter(measured).distanceTo(camera.position);
  const near = Math.max(
    toBox * 0.5,
    Math.min(nearest * 0.2, diagonal * 1e-4),
    diagonal * 1e-8,
  );
  const far = toCentre + diagonal;
  if (
    Math.abs(near / camera.near - 1) < 0.01 &&
    Math.abs(far / camera.far - 1) < 0.01
  )
    return;
  camera.near = near;
  camera.far = far;
  camera.updateProjectionMatrix();
}
