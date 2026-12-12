export type Triple = readonly [x: number, y: number, z: number];

/** How the file's whole numbers become coordinates. */
export type Grid = { readonly scale: Triple; readonly offset: Triple };
export type Box = { readonly min: Triple; readonly max: Triple };

/** The places along a node's box that its points can be at. */
export type Frame = {
  /** From the corner of the node's box to the first step, and the length of a step. */
  readonly start: Triple;
  readonly step: Triple;
  /** What the decoder needs to know: see decoder.ts. */
  readonly numbers: Float64Array<ArrayBuffer>;
};

/** Steps of a coordinate: 21 bits. */
const MOST_STEPS = 2 ** 21 - 1;
/** Cells along the side of a node's box, in which the decoder counts points. */
const CELLS = 32;

/**
 * The steps of the file's own grid wherever they are few enough, and nothing is
 * lost then: up to 2 km with millimetres. Otherwise as many as there can be.
 * `extent`: of all points, in the file's coordinates as the box is.
 */
export function frameOf(box: Box, extent: Box, { scale, offset }: Grid): Frame {
  const numbers = new Float64Array(12);
  const start: [number, number, number] = [0, 0, 0];
  const step: [number, number, number] = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    const [least, most, unit, origin] = [
      box.min[axis]!,
      box.max[axis]!,
      scale[axis]!,
      offset[axis]!,
    ];
    const side = most - least;
    let from = Math.max(least, extent.min[axis]!);
    let length = Math.min(most, extent.max[axis]!) - from;
    if (!(length >= 0)) [from, length] = [least, side];
    const first = Math.floor((from - origin) / unit - 1e-3);
    const fits =
      Math.ceil((from + length - origin) / unit + 1e-3) - first <= MOST_STEPS;
    const stepLength = fits ? unit : length / MOST_STEPS;
    const begin = fits ? first * unit + origin : from;
    [start[axis], step[axis]] = [begin - least, stepLength];
    numbers[axis] = fits ? 1 : unit / stepLength;
    numbers[3 + axis] = fits ? -first : (origin - from) / stepLength;
    numbers[6 + axis] = (stepLength / side) * CELLS;
    numbers[9 + axis] = ((begin - least) / side) * CELLS;
  }
  return { start, step, numbers };
}
