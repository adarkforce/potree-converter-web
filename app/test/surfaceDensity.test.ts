import { beforeAll, describe, expect, it } from "vitest";
import {
  coverOf,
  type Cover,
} from "../src/viewer/appearance/surfaceDensity.js";
import type { Triple } from "../src/points/frame.js";
import { CELL_BYTES, CELLS_AT, OUTSIDE_AT } from "../src/points/decoder.js";
import { pack, serveDecoder } from "./packedPointsFixture.js";

describe("coverOf", () => {
  beforeAll(serveDecoder);
  const SIDE = 64;
  /** A square of `count` by `count` points, in a corner of a cube of 64. */
  const square = (count: number, size: number, from = 0) =>
    Array.from(
      { length: count * count },
      (_, i) =>
        [
          from + ((i % count) + 0.5) * (size / count),
          from + (Math.floor(i / count) + 0.5) * (size / count),
          from + 7,
        ] as Triple,
    );
  const densityOf = ({ density }: Cover, side = SIDE) => density / side ** 2;

  it.each([
    ["a full node", 128, 64],
    ["a last node with few points", 20, 64],
    ["a small, dense object", 60, 16],
    ["a handful of points", 4, 64],
  ])(
    "finds the points per unit of surface of %s",
    async (_name, count, size) => {
      const ratio =
        densityOf(
          coverOf([await pack(square(count, size), SIDE)], undefined, 0),
        ) /
        ((count * count) / size ** 2);
      expect(ratio).toBeGreaterThan(0.8);
      expect(ratio).toBeLessThan(1.25);
    },
  );

  it("adds what the nodes above have in the box, as if all points were here", async () => {
    // A lattice of 160 by 160, of which each level has those that the ones above have left. The last one has a strip.
    const lattice = square(160, SIDE);
    const all = lattice.filter(([x, y]) => x < 8 && y < 8);
    const own = [
      lattice.filter((_, i) => i % 7 === 0),
      lattice.filter((_, i) => i % 7 !== 0 && i % 3 === 0),
      lattice.filter((_, i) => i % 7 !== 0 && i % 3 !== 0 && i % 2 === 0),
    ];
    const last = all.filter(
      (place) => !own.flat().includes(place) && place[1] < 3,
    );
    let cover: Cover | undefined;
    for (const [level, points] of [...own, last].entries()) {
      const side = SIDE / 2 ** level;
      const inside = points.filter((place) =>
        place.every((value) => value < side),
      );
      cover = coverOf([await pack(inside, side)], cover, 0);
    }
    const there =
      all.length -
      all.filter((place) => !own.flat().includes(place) && place[1] >= 3)
        .length;
    expect(cover!.points).toBe(last.length);
    expect((cover!.points + cover!.pointsAbove) / there).toBeGreaterThan(0.85);
    expect((cover!.points + cover!.pointsAbove) / there).toBeLessThan(1.15);
    const ratio = densityOf(cover!, SIDE / 8) / (there / 64);
    expect(ratio).toBeGreaterThan(0.7);
    expect(ratio).toBeLessThan(1.4);
  });

  it("counts a place once that two pieces have", async () => {
    const [one, other] = [
      await pack(square(64, 32), SIDE),
      await pack(square(64, 32), SIDE),
    ];
    const [once, twice] = [
      coverOf([one], undefined, 0),
      coverOf([one, other], undefined, 0),
    ];
    expect(twice.density / once.density).toBeCloseTo(2, 5);
    expect([...twice.counts]).toEqual([8192, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("finds no points on the surface of a node without points", () => {
    expect(coverOf([], undefined, 0).density).toBe(0);
  });

  it("finds a density of 2 for two points in one place", async () => {
    expect(
      coverOf(
        [
          await pack(
            [
              [1, 2, 3],
              [1, 2, 3],
            ],
            SIDE,
          ),
        ],
        undefined,
        0,
      ).density,
    ).toBe(2);
  });
});

/** Where each size of cells begins in `cells` and `above`: the bytes of 1, 1/8, 1/64 and 1/512 bit for each of the decoder's cells. */
const AT = [0, 4096, 4608, 4672] as const;
const ALL = 4680;

/** What the decoder says of a piece: the points in each octant, and the bytes of the cells that have points. */
const piece = (counts: readonly number[], cells: readonly number[] = []) => {
  const summary = new Uint32Array(OUTSIDE_AT + 1);
  summary.set(counts);
  new Uint8Array(summary.buffer, CELLS_AT * 4, CELL_BYTES).set(cells);
  return { summary };
};

/** The cover of a node above, with what `fill` puts in it. */
const parentWith = (
  counts: readonly number[],
  pointsAbove: number,
  fill: (cells: Uint8Array, above: Uint8Array) => void = () => {},
): Cover => {
  const [cells, above] = [new Uint8Array(ALL), new Uint8Array(ALL)];
  fill(cells, above);
  return {
    points: counts.reduce((sum, count) => sum + count, 0),
    counts: Float64Array.from(counts),
    pointsAbove,
    cells,
    above,
    density: 0,
  };
};

describe("coverOf, from the summaries of the decoder", () => {
  it("adds the points of each octant of pieces, and all of them", () => {
    const cover = coverOf(
      [piece([1, 2, 3, 4, 5, 6, 7, 8]), piece([10, 0, 0, 0, 0, 0, 0, 0])],
      undefined,
      0,
    );
    expect([[...cover.counts], cover.points]).toEqual([
      [11, 2, 3, 4, 5, 6, 7, 8],
      46,
    ]);
  });

  it("puts together the cells of pieces, one bit for each", () => {
    const cover = coverOf(
      [piece([1], [0b0101]), piece([1], [0b0011, 0, 0, 7])],
      undefined,
      0,
    );
    expect([...cover.cells.slice(0, 5)]).toEqual([0b0111, 0, 0, 7, 0]);
  });

  it("finds 4096 for 4 points in 1 cell of the decoder, which is 1/32 across: 4 over 1/1024", () => {
    expect(coverOf([piece([4], [1])], undefined, 0).density).toBe(4096);
  });

  it("stays with the cells of the decoder at 32 points in 8 of them, which is 4 in each", () => {
    expect(coverOf([piece([32], [0xff])], undefined, 0).density).toBe(
      32 / (8 / 1024),
    );
  });

  it("goes to cells twice as large at 20 points in 8 cells that are next to each other", () => {
    expect(coverOf([piece([20], [0xff])], undefined, 0).density).toBe(
      20 / (1 / 256),
    );
  });

  it("goes to cells 4 times as large at 20 points in 8 cells that are each on its own in their 8", () => {
    const cells = Array.from({ length: 8 }, () => 1);
    expect(coverOf([piece([20], cells)], undefined, 0).density).toBe(
      20 / (1 / 64),
    );
  });

  it("goes to cells 8 times as large at 20 points in 8 cells of that size that are each on its own", () => {
    const cells = Array.from({ length: 64 }, () => 1);
    expect(coverOf([piece([20], cells)], undefined, 0).density).toBe(
      20 / (1 / 16),
    );
  });
});

describe("coverOf, below a node that has points", () => {
  const patterned = (cells: Uint8Array, above: Uint8Array) => {
    for (let i = 0; i < ALL; i++) {
      cells[i] = (i % 251) + 1;
      above[i] = (i % 241) + 1;
    }
  };
  const child = coverOf(
    [],
    parentWith([0, 0, 0, 5, 0, 0, 0, 0], 0, patterned),
    3,
  );
  const parent = parentWith([], 0, patterned);

  it("takes from the parent's own cells those in the octant, as the smallest cells that come from above", () => {
    expect([...child.above.slice(AT[1], AT[2])]).toEqual([
      ...parent.cells.slice(3 * 512, 4 * 512),
    ]);
  });

  it("takes from the parent's cells of the first size above those in the octant, as the second", () => {
    expect([...child.above.slice(AT[2], AT[3])]).toEqual([
      ...parent.above.slice(AT[1] + 3 * 64, AT[1] + 4 * 64),
    ]);
  });

  it("takes from the parent's cells of the second size above those in the octant, as the third", () => {
    expect([...child.above.slice(AT[3], ALL)]).toEqual([
      ...parent.above.slice(AT[2] + 3 * 8, AT[2] + 4 * 8),
    ]);
  });

  it("has nothing from above at the cells of the decoder's size", () => {
    expect([...child.above.slice(0, AT[1])].every((byte) => byte === 0)).toBe(
      true,
    );
  });

  it("makes its larger cells of those that its own have, and those from above", () => {
    expect([...child.cells.slice(AT[1], AT[2])]).toEqual([
      ...child.above.slice(AT[1], AT[2]),
    ]);
  });
});

describe("coverOf, the points that the nodes above have in the octant", () => {
  const above = (cells: Uint8Array, aboveCells: Uint8Array) => {
    // In the octant 1's part of the larger cells' bytes: 16 bits of 80 at that size, and a byte just after each of the two parts that is not counted.
    aboveCells.fill(0xff, AT[1] + 64, AT[1] + 66);
    aboveCells.fill(0xff, AT[1], AT[1] + 8);
    aboveCells[AT[2]] = 0xff;
    aboveCells[AT[2] + 8] = 0xff;
    cells.fill(0);
  };

  it("takes a share of them by where they lie, when the parent knows where its own ancestors' points are: 16 of 80 bits", () => {
    const parent = parentWith([0, 30, 0, 0, 0, 0, 0, 0], 100, above);
    // In all, 8 bytes at the start and 2 more: 80 bits at the first size above; in the octant 1, 2 bytes: 16 bits of them.
    const { pointsAbove } = coverOf([], parent, 1);
    expect(pointsAbove).toBe(30 + 100 * (16 / 80));
  });

  it("takes a share of them by the points of the parent, when it does not know where its ancestors' points are", () => {
    const parent = parentWith([10, 30, 0, 0, 0, 0, 0, 0], 100);
    expect(coverOf([], parent, 1).pointsAbove).toBe(30 + 100 * (30 / 40));
  });

  it("takes none of them when the parent has no points and does not know where its ancestors' are", () => {
    const parent = parentWith([0, 0, 0, 0, 0, 0, 0, 0], 100);
    expect(coverOf([], parent, 1).pointsAbove).toBe(0);
  });

  it("has none without a parent", () => {
    expect(coverOf([piece([5])], undefined, 0).pointsAbove).toBe(0);
  });
});
