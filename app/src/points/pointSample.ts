import type { Frame } from "./frame.js";
import type { Packed } from "./decoder.js";

/** Some of a node's points, evenly among all. */
export type PointSample = {
  /** x, y and z from the corner of the node's box. */
  readonly places: Float32Array<ArrayBuffer>;
  /** As the decoder scales them, 0 to 65,535. */
  readonly intensities: Uint16Array<ArrayBuffer>;
  /** Each stands for so many points. */
  readonly every: number;
};

/** Of points that are packed for the GPU, `stride` words each. */
export function sampleOf(
  pieces: readonly Packed[],
  { start, step }: Pick<Frame, "start" | "step">,
  stride: number,
  most: number,
): PointSample {
  const points = pieces.reduce((sum, piece) => sum + piece.points, 0);
  const every = Math.max(1, Math.ceil(points / most));
  const count = Math.ceil(points / every);
  const [places, intensities] = [
    new Float32Array(count * 3),
    new Uint16Array(count),
  ];
  const [x0, y0, z0] = start;
  const [dx, dy, dz] = step;
  let [next, before] = [0, 0];
  for (const piece of pieces) {
    const words = "words" in piece ? piece.words : new Uint32Array(0);
    for (
      let i = next * every - before;
      i < piece.points;
      i = ++next * every - before
    ) {
      const [low, high] = [words[i * stride]!, words[i * stride + 1]!];
      places[next * 3] = x0 + (low & 0x1fffff) * dx;
      places[next * 3 + 1] = y0 + ((low >>> 21) | ((high & 0x3ff) << 11)) * dy;
      places[next * 3 + 2] = z0 + (high >>> 10) * dz;
      intensities[next] = words[i * stride + 2]!; // its lower half
    }
    before += piece.points;
  }
  return { places, intensities, every };
}
