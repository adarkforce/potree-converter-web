import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { PointDiscs } from "../src/viewer/appearance/pointDiscs.js";

const box = (low: readonly [number, number, number], size: number) =>
  new THREE.Box3(
    new THREE.Vector3(...low),
    new THREE.Vector3(...low).addScalar(size),
  );

describe("the radius of a point's disc", () => {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1e6);
  camera.up.set(0, 0, 1);
  const radii = new Map([
    ["r", 2],
    ["r4", 1],
    ["r43", 0.5],
    ["r1", 3],
    ["r10", 0.75],
    ["r2", 4],
    ["r20", 0.25],
  ]);
  const discs = new PointDiscs({
    camera,
    height: 800,
    pixelRatio: 2,
    spacing: { radii, largest: radii },
    size: 1,
    minSize: 0,
    maxSize: 1e9,
  });
  const root = { name: "r", boundingBox: box([0, 0, 0], 16) };
  /** The root's half of high x; its own child r43 is the quarter of high y and z. */
  const child = { name: "r4", boundingBox: box([8, 0, 0], 8) };

  it.each([
    { where: "the root", node: root, at: [1, 1, 1], radius: 2 },
    { where: "the root, over r4", node: root, at: [9, 1, 1], radius: 1 },
    { where: "the root, over r43", node: root, at: [9, 5, 5], radius: 0.5 },
    { where: "r4, over r43", node: child, at: [1, 5, 5], radius: 0.5 },
    {
      where: "the root, exactly half way along x",
      node: root,
      at: [8, 1, 1],
      radius: 1,
    },
    {
      where: "the root, exactly half way along y",
      node: root,
      at: [1, 8, 1],
      radius: 0.25,
    },
    {
      where: "the root, exactly half way along z",
      node: root,
      at: [1, 1, 8],
      radius: 0.75,
    },
    {
      where: "the root, over r20 after the half of y",
      node: root,
      at: [1, 9, 1],
      radius: 0.25,
    },
    {
      where: "the root, over r10 after the half of z",
      node: root,
      at: [1, 1, 9],
      radius: 0.75,
    },
  ] as const)(
    "of a point of $where is that of the finest node drawn there: $radius",
    ({ node, at: [x, y, z], radius }) => {
      expect(discs.radius(node, x, y, z, 10)).toBe(radius);
    },
  );
});

describe("the limits on the size of a disc", () => {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1e6);
  const radii = new Map([
    ["r", 0.001],
    ["big", 5],
  ]);
  // A pixel at a distance of 1 is 2 tan(25 degrees) / 800 high; sizes of 4 and 20 are 2 and 10 of the screen's pixels across: radii of 1 and 5 CSS pixels.
  const pixel = (2 * Math.tan((25 * Math.PI) / 180)) / 800;
  const discs = new PointDiscs({
    camera,
    height: 800,
    pixelRatio: 2,
    spacing: { radii, largest: radii },
    size: 1,
    minSize: 4,
    maxSize: 20,
  });
  const root = { name: "r", boundingBox: box([0, 0, 0], 16) };

  it("keeps the radius of a disc at one CSS pixel at the distance at which it is, when it would be smaller", () => {
    expect(discs.radius(root, 1, 1, 1, 10)).toBeCloseTo(pixel * 10, 9);
  });

  it("keeps the radius of a disc at 5 CSS pixels at the distance at which it is, when it would be larger", () => {
    expect(discs.largestRadius("big", 10)).toBeCloseTo(pixel * 5 * 10, 9);
  });

  it("measures the limits at one in pixels of the page, not of the screen", () => {
    expect([discs.minRadiusAtOne, discs.maxRadiusAtOne]).toEqual([
      expect.closeTo(pixel, 9),
      expect.closeTo(pixel * 5, 9),
    ]);
  });
});
