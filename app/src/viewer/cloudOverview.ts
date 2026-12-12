import * as THREE from "three";
import type { PointCloudOctree } from "potree-core";
import type { ColourMode } from "./appearance/colours.js";
import { cornersOf } from "./camera/framing.js";
import type { OpenCloud } from "./openCloud.js";

export type Range = readonly [low: number, high: number];

type Attribute = { readonly name: string; readonly range?: unknown };

/** The ways this cloud can be coloured, the most telling one first. */
export function colourModes(cloud: PointCloudOctree): ColourMode[] {
  const attributes =
    (cloud.pcoGeometry.pointAttributes as { attributes?: Attribute[] } | null)
      ?.attributes ?? [];
  const varies = (name: string) => {
    const range = attributes.find(
      (attribute) => attribute.name === name,
    )?.range;
    return Array.isArray(range) && highest(range[1]) > 0;
  };
  return [
    ...(varies("rgb") || varies("rgba") ? ["rgb" as const] : []),
    "elevation",
    ...(varies("intensity") ? ["intensity" as const] : []),
    ...(varies("classification") ? ["classification" as const] : []),
    ...(varies("number of returns") ? ["returns" as const] : []),
  ];
}

function highest(value: unknown): number {
  return Array.isArray(value) ? Math.max(...value.map(Number)) : Number(value);
}

/** Reused by `mainRange`, which runs while the camera moves. */
let scratch = new Float32Array(0);

/**
 * The range of most values, so that a few birds or stray echoes do not squeeze
 * everything else into one colour.
 */
export function mainRange(
  values: Float32Array,
  [from, to]: Range = [0.01, 0.99],
): Range {
  const { length } = values;
  if (length === 0) return [0, 1];
  if (scratch.length < length)
    scratch = new Float32Array(2 ** Math.ceil(Math.log2(length)));
  const kept = scratch.subarray(0, length);
  kept.set(values);
  // Two selections instead of a sort: this runs while the camera moves, with up to 40,000 heights.
  const last = length - 1;
  const high = select(kept, Math.round(to * last), 0, last);
  const low = select(kept, Math.round(from * last), 0, Math.round(to * last));
  if (high > low) return [low, high];
  const least = select(kept, 0, 0, last);
  const most = select(kept, last, 0, last);
  return [least, most > least ? most : least + 1];
}

/** The value that would be at `k` if `values` were sorted, between `left` and `right`, which are partly sorted afterwards (Hoare's selection). */
function select(
  values: Float32Array,
  k: number,
  left: number,
  right: number,
): number {
  while (right > left) {
    const pivot = values[(left + right) >> 1]!;
    let i = left;
    let j = right;
    while (i <= j) {
      while (values[i]! < pivot) i++;
      while (values[j]! > pivot) j--;
      if (i <= j) {
        const swap = values[i]!;
        values[i++] = values[j]!;
        values[j--] = swap;
      }
    }
    if (k <= j) right = j;
    else if (k >= i) left = i;
    else return values[k]!;
  }
  return values[k]!;
}

/** The points near most of the others: a few far away must not push the cloud out of the middle of the picture. */
export function withoutStrays(
  points: readonly THREE.Vector3[],
): THREE.Vector3[] {
  const bounds = (["x", "y", "z"] as const).map((axis) => {
    const [low, high] = mainRange(
      Float32Array.from(points, (point) => point[axis]),
    );
    const margin = (high - low) * 0.5;
    return { axis, low: low - margin, high: high + margin };
  });
  return points.filter((point) =>
    bounds.every(
      ({ axis, low, high }) => point[axis] >= low && point[axis] <= high,
    ),
  );
}

/** Every third value, from the third: the heights of x, y, z triplets. */
export function heights(
  positions: ArrayLike<number>,
  offset: number,
): Float32Array {
  const result = new Float32Array(Math.floor(positions.length / 3));
  for (let i = 0; i < result.length; i++)
    result[i] = positions[i * 3 + 2]! + offset;
  return result;
}

/** What the first node says about the whole cloud: the usual heights and intensities, and where it lies. */
export type Overview = {
  readonly elevation: Range;
  readonly intensity: Range;
  readonly outline: readonly THREE.Vector3[];
};

/** Reads the first node, which holds a sample of the whole cloud unless it is empty. Null until it has arrived. */
export function overviewOf(open: OpenCloud): Overview | null {
  const root = open.drawn[0]?.sceneNode;
  if (!root) return null;
  if (root.geometry.getAttribute("position").count === 0) {
    const { extent, intensity } = open;
    return {
      elevation: [extent.min.z, extent.max.z],
      intensity,
      outline: cornersOf(extent),
    };
  }
  const { geometry } = root;
  const positions = geometry.getAttribute("position");
  const intensities = geometry.getAttribute("intensity");
  const elevation = mainRange(
    heights(positions.array, root.matrixWorld.elements[14]!),
  );
  const intensity = mainRange(
    Float32Array.from({ length: intensities?.count ?? 0 }, (_, i) =>
      intensities!.getX(i),
    ),
  );
  const sample = Array.from({ length: positions.count }, (_, i) =>
    new THREE.Vector3()
      .fromBufferAttribute(positions, i)
      .applyMatrix4(root.matrixWorld),
  );
  return { elevation, intensity, outline: withoutStrays(sample) };
}

/** The colours span the usual ranges, not the extremes. */
export function applyOverview(open: OpenCloud, overview: Overview): void {
  const { material } = open.cloud;
  material.elevationRange = [...overview.elevation];
  material.intensityRange = [...overview.intensity];
}
