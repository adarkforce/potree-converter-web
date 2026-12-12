import { CELL_BYTES, CELLS_AT, type Packed } from "../../points/decoder.js";

/** Cells along the side of a node's box. The decoder has marked those that have points. */
const CELLS = 32;
/** With fewer points in a cell, cells of the surface would be empty by chance. */
const POINTS_PER_CELL = 4;
/** Of a surface, this many of the eight cells in a larger one. */
const OF_EIGHT = 4;
/** Sizes of cells, from the decoder's to half the box, and the bytes that one bit for each takes. */
const BYTES = [CELL_BYTES, CELL_BYTES / 8, CELL_BYTES / 64, CELL_BYTES / 512];
const START = [
  0,
  CELL_BYTES,
  CELL_BYTES * (1 + 1 / 8),
  CELL_BYTES * (1 + 1 / 8 + 1 / 64),
];
const ALL_BYTES = START[3]! + BYTES[3]!;

/**
 * Where the points of a node and of those above it lie. The cells are in Morton
 * order, so that an octant's are next to each other: they are the cells of the
 * next size of the node below. What is above that one has cells twice as large.
 */
export type Cover = {
  /** Own points, in all and in each octant, and those of the nodes above in this box. */
  readonly points: number;
  readonly counts: Float64Array;
  readonly pointsAbove: number;
  /** A bit for each cell with points: the smallest from this node alone, and each larger size from one node further above. */
  readonly cells: Uint8Array;
  /** Of those, for each size. */
  readonly above: Uint8Array;
  /** Points for each unit of the surface, when the box's side is 1. */
  readonly density: number;
};

const BITS = Uint8Array.from(
  { length: 256 },
  (_, byte) => [1, 2, 4, 8, 16, 32, 64, 128].filter((bit) => byte & bit).length,
);

/** Of a node whose pieces have come, with the cover of the one above it. */
export function coverOf(
  pieces: readonly Pick<Packed, "summary">[],
  parent: Cover | undefined,
  octant: number,
): Cover {
  const cells = new Uint8Array(ALL_BYTES);
  const above = new Uint8Array(ALL_BYTES);
  const counts = new Float64Array(8);
  for (const { summary } of pieces) {
    for (let i = 0; i < 8; i++) counts[i]! += summary[i]!;
    const own = new Uint8Array(
      summary.buffer,
      summary.byteOffset + CELLS_AT * 4,
      CELL_BYTES,
    );
    for (let i = 0; i < CELL_BYTES; i++) cells[i]! |= own[i]!;
  }
  if (parent) {
    copyOctant(parent.cells, 0, octant, above, 1);
    copyOctant(parent.above, 1, octant, above, 2);
    copyOctant(parent.above, 2, octant, above, 3);
  }
  const points = counts.reduce((sum, count) => sum + count, 0);
  const pointsAbove = parent
    ? parent.counts[octant]! +
      parent.pointsAbove * shareOf(parent, above, octant)
    : 0;
  return {
    points,
    counts,
    pointsAbove,
    cells,
    above,
    density: densityOf(cells, above, points + pointsAbove),
  };
}

function copyOctant(
  from: Uint8Array,
  size: number,
  octant: number,
  to: Uint8Array,
  next: number,
): void {
  const bytes = BYTES[next]!;
  const first = START[size]! + octant * bytes;
  for (let i = 0; i < bytes; i++) to[START[next]! + i] = from[first + i]!;
}

/** Of the points above a node, the part in one octant: by where they are, as they lie about evenly. */
function shareOf(
  { above, counts, points }: Cover,
  ofChild: Uint8Array,
  octant: number,
): number {
  const all = bitsIn(above, 1);
  return all > 0
    ? bitsIn(ofChild, 2) / all
    : points > 0
      ? counts[octant]! / points
      : 0;
}

function bitsIn(cells: Uint8Array, size: number): number {
  let bits = 0;
  for (let i = START[size]!, end = i + BYTES[size]!; i < end; i++)
    bits += BITS[cells[i]!]!;
  return bits;
}

/** The smallest cells that so many points can fill show the surface. Fills in the larger cells. */
function densityOf(
  cells: Uint8Array,
  above: Uint8Array,
  points: number,
): number {
  if (points === 0) return 0;
  const taken = [bitsIn(cells, 0), 0, 0, 0, 1];
  const onlyAbove = [0, 0, 0, 0];
  for (let size = 1; size < 4; size++) {
    const [from, to] = [START[size - 1]!, START[size]!];
    for (let i = 0; i < BYTES[size]!; i++) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit++)
        if (cells[from + i * 8 + bit]! !== 0) byte |= 1 << bit;
      const both = byte | above[to + i]!;
      cells[to + i] = both;
      taken[size]! += BITS[both]!;
      onlyAbove[size]! += BITS[both]! - BITS[byte]!;
    }
  }
  // Where only larger cells are known, their surface in smaller ones.
  for (let size = 2, more = 0; size >= 0; size--)
    taken[size]! += more = OF_EIGHT * (more + onlyAbove[size + 1]!);
  let [size, side] = [0, 1 / CELLS];
  while (size < 4 && points < POINTS_PER_CELL * taken[size]!)
    [size, side] = [size + 1, side * 2];
  return points / (taken[size]! * (size === 4 ? 1 : side * side));
}
