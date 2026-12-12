import { octantOffset } from "potree-converter-web/internal/hierarchy";
import type { Box, Triple } from "../points/frame.js";
import type { Country, CopcFile } from "./countryList.js";

/** A node of the country's octree: its level, and its place among the boxes of that level. */
export type Cell = {
  readonly level: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
};
/** A node of a file's octree that a cell can have points from. */
export type Part = {
  readonly file: CopcFile;
  readonly depth: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

/** Cells are numbered by the way to them from the first one, three bits a level, after a one. */
export function numberOf({ level, x, y, z }: Cell): bigint {
  let number = 1n;
  for (let bit = level - 1; bit >= 0; bit--)
    number =
      (number << 3n) |
      BigInt(
        (((x >> bit) & 1) << 2) | (((y >> bit) & 1) << 1) | ((z >> bit) & 1),
      );
  return number;
}

/** 0 is the first cell too: the viewer knows no other place to begin. */
export function cellOf(number: bigint): Cell {
  const way = number > 0n ? number.toString(8) : "1";
  // Its octal digits are the octants. The first digit has the one that goes before them.
  const octants = [...way.slice(1)].map(Number);
  return octants.reduce<Cell>(childOf, { level: 0, x: 0, y: 0, z: 0 });
}

export function childOf({ level, x, y, z }: Cell, octant: number): Cell {
  const [dx, dy, dz] = octantOffset(octant);
  return { level: level + 1, x: x * 2 + dx, y: y * 2 + dy, z: z * 2 + dz };
}

export function boxOf(
  { corner, side }: Country,
  { level, x, y, z }: Cell,
): Box {
  const size = side / 2 ** level;
  const min: Triple = [
    corner[0] + x * size,
    corner[1] + y * size,
    corner[2] + z * size,
  ];
  return { min, max: [min[0] + size, min[1] + size, min[2] + size] };
}

/** The depth of a file's octree whose boxes are about as large as the country's at this level. Below zero: larger than the whole file. */
export function depthAt(
  { side }: Country,
  level: number,
  fileSide: number,
): number {
  return level + Math.round(Math.log2(fileSide / side));
}

/** The nodes of a file's octree at this depth that share space with a box. */
export function partsIn(file: CopcFile, depth: number, box: Box): Part[] {
  const count = 2 ** depth;
  const size = file.side / count;
  const [xs, ys, zs] = [0, 1, 2].map((axis) => {
    // A point at the far side of the file's cube is in its last node.
    const first = Math.min(
      count - 1,
      Math.max(0, Math.floor((box.min[axis]! - file.corner[axis]!) / size)),
    );
    const end = Math.min(
      count,
      Math.ceil((box.max[axis]! - file.corner[axis]!) / size),
    );
    return Array.from(
      { length: Math.max(0, end - first) },
      (_, i) => first + i,
    );
  }) as [number[], number[], number[]];
  return xs.flatMap((x) =>
    ys.flatMap((y) => zs.map((z) => ({ file, depth, x, y, z }))),
  );
}

/** No other box has points of this node. */
export function isInside({ file, depth, x, y, z }: Part, box: Box): boolean {
  const size = file.side / 2 ** depth;
  return [x, y, z].every((at, axis) => {
    const start = file.corner[axis]! + at * size;
    return start >= box.min[axis]! && start + size <= box.max[axis]!;
  });
}

/** The part of a node's area, seen from above, that is in a box. */
export function shareIn({ file, depth, x, y }: Part, box: Box): number {
  const size = file.side / 2 ** depth;
  const along = (axis: 0 | 1, at: number) => {
    const start = file.corner[axis] + at * size;
    return (
      Math.max(
        0,
        Math.min(start + size, box.max[axis]) - Math.max(start, box.min[axis]),
      ) / size
    );
  };
  return along(0, x) * along(1, y);
}
