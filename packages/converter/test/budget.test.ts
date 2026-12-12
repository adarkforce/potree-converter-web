import { describe, expect, it } from "vitest";
import { storageNeeded, storageShortage } from "../src/storage/budget.js";

describe("storageNeeded", () => {
  // LAS record and octree record (computeOutputAttributes) of formats 0 to 8: the octree splits the returns
  // into two bytes, and formats 0 to 5 also have classification flags, so format 0 grows the most (20 to 22).
  it.each([
    [0, 20, 22],
    [1, 28, 30],
    [2, 26, 28],
    [3, 34, 36],
    [4, 57, 30],
    [5, 63, 36],
    [6, 30, 31],
    [7, 36, 37],
    [8, 38, 39],
  ])(
    "leaves a quarter more than the octree's records of format %i when they are not compressed",
    (_format, las, octree) => {
      expect(
        storageNeeded(
          { compressed: false, points: 1000, recordLength: las },
          1000 * las,
          "none",
        ),
      ).toBeGreaterThanOrEqual(1.25 * 1000 * octree);
    },
  );

  it("takes twice a LAZ file for a compressed octree", () => {
    expect(
      storageNeeded(
        { compressed: true, points: 1000, recordLength: 36 },
        6000,
        "brotli",
      ),
    ).toBe(12_000);
  });

  it("takes 0.4 times the records of a LAS file for a compressed octree", () => {
    expect(
      storageNeeded(
        { compressed: false, points: 1000, recordLength: 36 },
        50_000,
        "meshopt",
      ),
    ).toBeCloseTo(14_400);
  });

  it("goes by the records, not the file, for an octree that is not compressed", () => {
    expect(
      storageNeeded(
        { compressed: true, points: 1000, recordLength: 36 },
        6000,
        "none",
      ),
    ).toBeCloseTo(50_400);
  });
});

describe("storageShortage", () => {
  const GiB = 1024 ** 3;

  it("reports what is needed and what is free when a cloud does not fit", () => {
    expect(
      storageShortage(4 * GiB, { quota: 5 * GiB, usage: 2 * GiB }),
    ).toEqual({ neededBytes: 4 * GiB, freeBytes: 3 * GiB });
  });

  it("reports nothing when a cloud fits", () => {
    expect(
      storageShortage(3 * GiB, { quota: 5 * GiB, usage: 2 * GiB }),
    ).toBeNull();
  });

  it("does not believe the 10 GiB that Chrome reports for any larger disk", () => {
    expect(storageShortage(12 * GiB, { quota: 10 * GiB, usage: 0 })).toBeNull();
  });

  it("does not believe 10 GiB free left by a larger quota", () => {
    expect(
      storageShortage(12 * GiB, { quota: 17 * GiB, usage: 7 * GiB }),
    ).toBeNull();
  });

  it("lets the conversion try when the browser reports nothing", () => {
    expect(storageShortage(12 * GiB, {})).toBeNull();
  });
});
