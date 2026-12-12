import { describe, expect, it, vi } from "vitest";
import { FileTable } from "../src/country/fileTable.js";
import { Nearby } from "../src/country/nearby.js";
import type { Box } from "../src/points/frame.js";

/** Files of random sizes and places, some outside the cube and some with no size, in millimetres from its corner. */
function table(count: number, seed: number): FileTable {
  let state = seed;
  const random = () =>
    (state = (state * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31;
  const columns: Record<string, Float64Array> = {};
  for (const name of [
    "points",
    "pointsGiga",
    "format",
    "recordBytes",
    "unitsX",
    "unitsY",
    "unitsZ",
    "offsetX",
    "offsetY",
    "offsetZ",
    "side",
    "indexAt",
    "indexAtGB",
    "indexSize",
  ])
    columns[name] = new Float64Array(count);
  for (const axis of ["X", "Y", "Z"])
    [columns[`min${axis}`], columns[`max${axis}`]] = [
      new Float64Array(count),
      new Float64Array(count),
    ];
  for (let file = 0; file < count; file++) {
    for (const axis of ["X", "Y", "Z"]) {
      const start = Math.round((random() * 1.2 - 0.1) * 1_000_000);
      columns[`min${axis}`]![file] = start;
      columns[`max${axis}`]![file] =
        start + (random() < 0.05 ? 0 : Math.round(random() * 60_000));
    }
  }
  return new FileTable(
    columns,
    [0, 0, 0],
    ["https://example.org/"],
    (file) => `${file}.copc.laz`,
  );
}

describe("the files near a box", () => {
  for (const along of [4, 64, 2048]) {
    it(`are those that a look at every file finds, with ${along} squares along a side`, () => {
      const files = table(3_000, along);
      const nearby = new Nearby(files, [0, 0, 0], 1_000, along);
      let state = along;
      const random = () => (state = (state * 69_069 + 1) % 2 ** 32) / 2 ** 32;
      for (let i = 0; i < 2_000; i++) {
        // Some boxes begin and end on the borders of squares.
        const at = () =>
          random() < 0.3
            ? Math.round(random() * along) * (1_000 / along)
            : random() * 1_000;
        const [x, y, z] = [at(), at(), at()];
        const size = random() < 0.5 ? 1_000 / along : random() * 300;
        const box: Box = {
          min: [x, y, z],
          max: [x + size, y + size, z + size],
        };
        const everyFile = Array.from(
          { length: files.count },
          (_, file) => file,
        ).filter((file) => files.overlaps(file, box));
        expect([...nearby.in(box)].sort((a, b) => a - b)).toEqual(everyFile);
      }
    });
  }
});

/** 16 files of 50 metres in a country of 1,000 metres from (500, 500), one at the middle of each of 4 by 4 squares: file i + 4 * j is in square (i, j). */
function sixteenFiles(): FileTable {
  const metres = (file: number, axis: "i" | "j", end: number) =>
    ((axis === "i" ? file % 4 : Math.floor(file / 4)) * 250 + 100 + end) *
    1_000;
  const columns: Record<string, Float64Array> = {};
  for (const name of [
    "points",
    "pointsGiga",
    "format",
    "recordBytes",
    "unitsX",
    "unitsY",
    "unitsZ",
    "offsetX",
    "offsetY",
    "offsetZ",
    "side",
    "indexAt",
    "indexAtGB",
    "indexSize",
    "minZ",
  ])
    columns[name] = new Float64Array(16);
  const each = (make: (file: number) => number) =>
    Float64Array.from({ length: 16 }, (_, file) => make(file));
  columns.minX = each((file) => metres(file, "i", 0));
  columns.maxX = each((file) => metres(file, "i", 50));
  columns.minY = each((file) => metres(file, "j", 0));
  columns.maxY = each((file) => metres(file, "j", 50));
  columns.maxZ = each(() => 1_000);
  return new FileTable(columns, [500, 500, 0], [""], (file) => `${file}`);
}

describe("the files that are asked about a box", () => {
  const corner: [number, number, number] = [500, 500, 0];
  const asked = (box: Box, along = 4) => {
    const files = sixteenFiles();
    const overlaps = vi.spyOn(files, "overlaps");
    const found = new Nearby(files, corner, 1_000, along).in(box);
    return { found, asked: overlaps.mock.calls.map(([file]) => file) };
  };

  it("are those of the one square that holds the box, not the others", () => {
    expect(asked({ min: [760, 1010, 0], max: [990, 1240, 10] })).toEqual({
      found: [9],
      asked: [9],
    });
  });

  it("are all of them for a box that holds two squares along the first axis", () => {
    expect(asked({ min: [510, 510, 0], max: [990, 740, 10] }).asked).toEqual(
      Array.from({ length: 16 }, (_, file) => file),
    );
  });

  it("are all of them for a box that holds two squares along the second axis", () => {
    expect(asked({ min: [510, 510, 0], max: [740, 990, 10] }).asked).toEqual(
      Array.from({ length: 16 }, (_, file) => file),
    );
  });

  it("are those of the one square at the end of the country for a box that goes past it", () => {
    expect(asked({ min: [1260, 1260, 0], max: [5000, 5000, 10] })).toEqual({
      found: [15],
      asked: [15],
    });
  });

  it("are those of the first square for a box that begins before the country", () => {
    expect(asked({ min: [-5000, -5000, 0], max: [740, 740, 10] })).toEqual({
      found: [0],
      asked: [0],
    });
  });

  it("are found with no more than 1024 squares along a side, whatever number is asked for", () => {
    expect(
      asked({ min: [760, 1010, 0], max: [990, 1240, 10] }, 1_000_000).found,
    ).toEqual([9]);
  });
});
