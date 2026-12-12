import { describe, expect, it } from "vitest";
import {
  cellOf,
  childOf,
  isInside,
  numberOf,
  partsIn,
  shareIn,
  type Part,
} from "../src/country/countryOctree.js";
import type { CopcFile } from "../src/country/countryList.js";
import type { Box } from "../src/points/frame.js";

/** Only the cube of the file counts here. */
const fileAt = (corner: [number, number, number], side: number) =>
  ({ corner, side }) as unknown as CopcFile;
const FILE = fileAt([10, 20, 30], 100);
const box = (
  min: [number, number, number],
  max: [number, number, number],
): Box => ({ min, max });

describe("the number of a cell", () => {
  it("is 1 for the first cell", () => {
    expect(numberOf({ level: 0, x: 0, y: 0, z: 0 })).toBe(1n);
  });

  it("is the octant after the one for a cell of the first level", () => {
    expect(numberOf({ level: 1, x: 1, y: 0, z: 1 })).toBe(0o15n);
  });

  it("has an octant for each level for a cell of the second level", () => {
    expect(numberOf({ level: 2, x: 3, y: 0, z: 1 })).toBe(0o145n);
  });

  it("gives back the cell of the first level", () => {
    expect(cellOf(0o15n)).toEqual({ level: 1, x: 1, y: 0, z: 1 });
  });

  it("gives back the cell of the second level", () => {
    expect(cellOf(0o145n)).toEqual({ level: 2, x: 3, y: 0, z: 1 });
  });

  it("gives back the first cell for 0, where the viewer begins", () => {
    expect(cellOf(0n)).toEqual({ level: 0, x: 0, y: 0, z: 0 });
  });
});

describe("the child of a cell", () => {
  it("doubles each place and adds the octant's step on each axis", () => {
    expect(childOf({ level: 1, x: 1, y: 1, z: 1 }, 6)).toEqual({
      level: 2,
      x: 3,
      y: 3,
      z: 2,
    });
  });
});

describe("the nodes of a file that a box shares space with", () => {
  it("are those of the depth whose area touches the box, with the corner and the node's size taken in", () => {
    const parts = partsIn(
      fileAt([0, 0, 0], 100),
      2,
      box([30, 30, 0], [60, 60, 50]),
    );
    expect(parts.map(({ depth, x, y, z }) => [depth, x, y, z])).toEqual([
      [2, 1, 1, 0],
      [2, 1, 1, 1],
      [2, 1, 2, 0],
      [2, 1, 2, 1],
      [2, 2, 1, 0],
      [2, 2, 1, 1],
      [2, 2, 2, 0],
      [2, 2, 2, 1],
    ]);
  });
});

describe("a node that no other box has points of", () => {
  /** The node at x 1 of depth 1: from 60 to 110, from 20 to 70, from 30 to 80. */
  const part: Part = { file: FILE, depth: 1, x: 1, y: 0, z: 0 };

  it("is inside a box of exactly its size", () => {
    expect(isInside(part, box([60, 20, 30], [110, 70, 80]))).toBe(true);
  });

  it("is inside a box larger than it", () => {
    expect(isInside(part, box([0, 0, 0], [200, 200, 200]))).toBe(true);
  });

  it("is not inside a box that begins after it on one axis", () => {
    expect(isInside(part, box([61, 20, 30], [200, 200, 200]))).toBe(false);
  });

  it("is not inside a box that ends before it on one axis", () => {
    expect(isInside(part, box([0, 0, 0], [109, 200, 200]))).toBe(false);
  });

  it("is not inside a box that holds it on two axes and not on the third", () => {
    expect(isInside(part, box([0, 0, 0], [200, 200, 79]))).toBe(false);
  });
});

describe("the share of a node in a box", () => {
  /** The node at x 1, y 1 of depth 1: from 60 to 110 and from 70 to 120. */
  const part: Part = { file: FILE, depth: 1, x: 1, y: 1, z: 0 };

  it("is the product of the shares on the two axes seen from above", () => {
    expect(shareIn(part, box([80, 0, 0], [200, 95, 100]))).toBeCloseTo(0.3);
  });

  it("is 0 for a box that does not touch it", () => {
    expect(shareIn(part, box([0, 0, 0], [50, 50, 50]))).toBe(0);
  });

  it("is 1 for a box that holds all of it", () => {
    expect(shareIn(part, box([0, 0, 0], [200, 200, 200]))).toBe(1);
  });
});
