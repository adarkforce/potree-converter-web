import { describe, expect, it } from "vitest";
import { FileTable } from "../src/country/fileTable.js";
import type { Box } from "../src/points/frame.js";

type Row = Partial<Record<string, number>>;

/** Two files' worth of columns, as the list gives them: millimetres from the country's corner. */
function tableOf(
  rows: readonly Row[],
  corner: [number, number, number] = [0, 0, 0],
): FileTable {
  const base: Record<string, number> = {
    points: 0,
    pointsGiga: 0,
    minX: 0,
    minY: 0,
    minZ: 0,
    maxX: 0,
    maxY: 0,
    maxZ: 0,
    side: 0,
    format: 6,
    recordBytes: 30,
    indexAt: 0,
    indexAtGB: 0,
    indexSize: 0,
    unitsX: 100,
    unitsY: 100,
    unitsZ: 100,
    offsetX: 0,
    offsetY: 0,
    offsetZ: 0,
  };
  const columns = Object.fromEntries(
    Object.keys(base).map((name) => [
      name,
      Float64Array.from(rows, (row) => row[name] ?? base[name]!),
    ]),
  );
  return new FileTable(
    columns,
    corner,
    ["https://a.test/", "https://b.test/"],
    (file) => `f${file}.laz`,
  );
}

describe("a country's file table", () => {
  it("has the corner and the millimetres of each file's points in metres", () => {
    const table = tableOf(
      [
        {
          minX: 500,
          minY: 1500,
          minZ: 2500,
          maxX: 3500,
          maxY: 4500,
          maxZ: 5500,
        },
        {
          minX: 1000,
          minY: 2000,
          minZ: 3000,
          maxX: 4000,
          maxY: 5000,
          maxZ: 6000,
        },
      ],
      [1000, 2000, 3000],
    );
    expect([
      table.min.map((column) => [...column]),
      table.max.map((column) => [...column]),
    ]).toEqual([
      [
        [1000.5, 1001],
        [2001.5, 2002],
        [3002.5, 3003],
      ],
      [
        [1003.5, 1004],
        [2004.5, 2005],
        [3005.5, 3006],
      ],
    ]);
  });

  it("has the side of each file's octree in metres", () => {
    expect([...tableOf([{ side: 1500 }, { side: 64000 }]).side]).toEqual([
      1.5, 64,
    ]);
  });

  it("counts its files", () => {
    expect(tableOf([{}, {}, {}]).count).toBe(3);
  });

  it("counts the points of a file beyond what four bytes hold", () => {
    expect(tableOf([{ pointsGiga: 2, points: 5 }]).pointsOf(0)).toBe(
      2_147_483_653,
    );
  });
});

describe("the files that share space with a box", () => {
  /** One file, from 10 to 40 metres, from 20 to 50, from 30 to 60. */
  const table = tableOf([
    {
      minX: 10_000,
      minY: 20_000,
      minZ: 30_000,
      maxX: 40_000,
      maxY: 50_000,
      maxZ: 60_000,
    },
  ]);
  const big: Box = { min: [0, 0, 0], max: [100, 100, 100] };
  const along = (axis: number, edge: "min" | "max", value: number): Box => ({
    min: [...big.min] as Box["min"],
    max: [...big.max] as Box["max"],
    ...{ [edge]: big[edge].map((v, i) => (i === axis ? value : v)) },
  });

  it("is the one inside the box", () => {
    expect(table.overlaps(0, big)).toBe(true);
  });

  it.each([0, 1, 2])(
    "does not include a file for a box that ends where it begins on axis %i, the end of a box being out of it",
    (axis) => {
      expect(table.overlaps(0, along(axis, "max", 10 + axis * 10))).toBe(false);
    },
  );

  it.each([0, 1, 2])(
    "includes a file for a box that begins where it ends on axis %i, the end of a file being in it",
    (axis) => {
      expect(table.overlaps(0, along(axis, "min", 40 + axis * 10))).toBe(true);
    },
  );

  it.each([0, 1, 2])(
    "does not include a file for a box that begins after it ends on axis %i",
    (axis) => {
      expect(table.overlaps(0, along(axis, "min", 40.5 + axis * 10))).toBe(
        false,
      );
    },
  );
});

describe("a file of the table", () => {
  const table = tableOf(
    [
      {
        points: 7,
        pointsGiga: 1,
        format: 7,
        recordBytes: 36,
        minX: 1000,
        minY: 2000,
        minZ: 3000,
        maxX: 4000,
        maxY: 5000,
        maxZ: 6000,
        side: 8000,
        indexAt: 9,
        indexAtGB: 2,
        indexSize: 512,
        unitsX: 100,
        unitsY: 100,
        unitsZ: 1000,
        offsetX: 12,
        offsetY: 3,
        offsetZ: 0,
      },
      {
        unitsZ: 1000,
        offsetX: 1,
        offsetY: 23,
      },
    ],
    [10, 20, 30],
  );

  it("has what the columns hold of it, its addresses with the name at each folder", () => {
    expect(table.copcFile(0)).toEqual({
      addresses: ["https://a.test/f0.laz", "https://b.test/f0.laz"],
      points: 1_073_741_831,
      format: 7,
      recordBytes: 36,
      grid: { units: [100, 100, 1000], offset: [12, 3, 0] },
      min: [11, 22, 33],
      max: [14, 25, 36],
      corner: [11, 22, 33],
      side: 8,
      index: { offset: 2_147_483_657, size: 512 },
    });
  });

  it("is the same object each time it is asked for", () => {
    expect(table.copcFile(0)).toBe(table.copcFile(0));
  });

  it("has a grid of its own when its numbers are not the same as those of another, even if they read the same joined", () => {
    expect(table.copcFile(1).grid).toEqual({
      units: [100, 100, 1000],
      offset: [1, 23, 0],
    });
  });

  it("has the grid of another file when all its numbers are the same", () => {
    const same = tableOf([{}, {}]);
    expect(same.copcFile(1).grid).toBe(same.copcFile(0).grid);
  });
});
