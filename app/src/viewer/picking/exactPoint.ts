import {
  frameOf,
  type Frame,
  type Grid,
  type Triple,
} from "../../points/frame.js";
import type { Packed } from "../../points/decoder.js";

/** Steps a point is placed with, 21 bits each: see frame.ts. */
const STEP_BITS = 0x1f_ffff;

/**
 * Where to look again for a point that was drawn at `near`, in a node of this side.
 * A point is drawn at most side / 2^22 from its place, and a little more for the
 * GPU's 32-bit numbers: a box 64 times as large holds it. It is never more than
 * 2^20 of the file's own steps across, so that a frame over it keeps them all
 * (frame.ts), and never less than 64 of them.
 */
export function lookAgain(
  near: Triple,
  side: number,
  grid: Grid,
): { readonly frame: Frame; readonly half: Triple } {
  const half = [0, 1, 2].map((axis) =>
    Math.min(
      Math.max(side * 2 ** -16, 64 * grid.scale[axis]!),
      2 ** 19 * grid.scale[axis]!,
    ),
  ) as unknown as Triple;
  const box = {
    min: near.map((value, axis) => value - half[axis]!) as unknown as Triple,
    max: near.map((value, axis) => value + half[axis]!) as unknown as Triple,
  };
  return { frame: frameOf(box, box, grid), half };
}

/**
 * The point nearest to `near` among those packed with a frame of `lookAgain`, as the
 * file has it: its whole numbers times the scale plus the offset, in doubles. Null
 * when no point is in the box, or the frame does not keep the file's steps.
 */
export function nearestExact(
  pieces: readonly Packed[],
  frame: Frame,
  near: Triple,
  half: Triple,
  { scale, offset }: Grid,
): Triple | null {
  const { numbers } = frame;
  if (numbers[0] !== 1 || numbers[1] !== 1 || numbers[2] !== 1) return null;
  let best: Triple | null = null;
  let nearest = Infinity;
  for (const piece of pieces) {
    if (!("words" in piece) || piece.points === 0) continue;
    const { words, points } = piece;
    const stride = words.length / points;
    for (let i = 0; i < words.length; i += stride) {
      const low = words[i]!;
      const high = words[i + 1]!;
      // steps = whole number - first, and numbers[3 + axis] = -first.
      const x = ((low & STEP_BITS) - numbers[3]!) * scale[0]! + offset[0]!;
      const y =
        ((((low >>> 21) | ((high & 0x3ff) << 11)) & STEP_BITS) - numbers[4]!) *
          scale[1]! +
        offset[1]!;
      const z =
        (((high >>> 10) & STEP_BITS) - numbers[5]!) * scale[2]! + offset[2]!;
      const offX = x - near[0]!;
      const offY = y - near[1]!;
      const offZ = z - near[2]!;
      // What was outside the box was put on its faces.
      const inside =
        Math.abs(offX) < half[0]! &&
        Math.abs(offY) < half[1]! &&
        Math.abs(offZ) < half[2]!;
      const squared = offX * offX + offY * offY + offZ * offZ;
      if (inside && squared < nearest) {
        nearest = squared;
        best = [x, y, z];
      }
    }
  }
  return best;
}
