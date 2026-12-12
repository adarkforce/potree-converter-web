import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  heights,
  mainRange,
  withoutStrays,
} from "../src/viewer/cloudOverview.js";
import { randoms } from "./packedPointsFixture.js";

describe("mainRange", () => {
  it("leaves out the stray values at both ends", () => {
    const values = Float32Array.from({ length: 1000 }, (_, i) => i / 10);
    values[0] = -5000;
    values[999] = 9000;
    expect(mainRange(values)).toEqual([Math.fround(1), Math.fround(98.9)]);
  });

  it("is 0 to 1 for no values", () => {
    expect(mainRange(new Float32Array())).toEqual([0, 1]);
  });

  it("is one wide for values that are all the same", () => {
    expect(mainRange(new Float32Array([7, 7, 7]))).toEqual([7, 8]);
  });

  it("is from the least to the most value when nearly all are the same", () => {
    expect(
      mainRange(new Float32Array([...new Array<number>(500).fill(3), 9])),
    ).toEqual([3, 9]);
  });
});

describe("withoutStrays", () => {
  const cloud = Array.from(
    { length: 400 },
    (_, i) => new THREE.Vector3(i % 20, Math.floor(i / 20), i % 3),
  );
  const strays = [
    new THREE.Vector3(9e5, 5, 1),
    new THREE.Vector3(5, -9e5, 1),
    new THREE.Vector3(5, 5, 8000),
  ];

  it("leaves out the few points far from the others, in any direction", () => {
    expect(withoutStrays([...cloud, ...strays])).toEqual(cloud);
  });

  it("leaves out a point that lies more than half the main range beyond it, and keeps the others", () => {
    const line = Array.from(
      { length: 100 },
      (_, i) => new THREE.Vector3(i, 0, 0),
    );
    const stray = new THREE.Vector3(170, 0, 0);
    expect(withoutStrays([...line, stray])).toEqual(line);
  });

  it("keeps points that are all far from each other", () => {
    expect(withoutStrays(strays)).toEqual(strays);
  });
});

it("heights are the third value of each place, raised by the offset", () => {
  expect([...heights([1, 2, 3, 4, 5, 6], 100)]).toEqual([103, 106]);
});

it("mainRange finds the range of values that a sort finds, with many equal ones", () => {
  const random = randoms(7);
  for (let round = 0; round < 200; round++) {
    const values = Float32Array.from(
      { length: 1 + Math.floor(random() * 3000) },
      () => (random() < 0.3 ? Math.round(random() * 5) : random() * 100),
    );
    const sorted = values.slice().sort();
    const at = (fraction: number) =>
      sorted[Math.round(fraction * (sorted.length - 1))]!;
    for (const range of [
      [0.01, 0.99],
      [0.05, 0.95],
      [0, 1],
    ] as const) {
      const [low, high] = [at(range[0]), at(range[1])];
      const [least, most] = [sorted[0]!, sorted.at(-1)!];
      expect(mainRange(values, range)).toEqual(
        high > low ? [low, high] : [least, most > least ? most : least + 1],
      );
    }
  }
});
