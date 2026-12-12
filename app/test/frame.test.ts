import { describe, expect, it } from "vitest";
import { frameOf, type Box, type Triple } from "../src/points/frame.js";

const MOST_STEPS = 2 ** 21 - 1;
const same = (value: number): Triple => [value, value, value];
const cube = (min: number, max: number): Box => ({
  min: same(min),
  max: same(max),
});
const millimetres = { scale: same(0.001), offset: same(0) };
const near = (values: readonly number[]) =>
  values.map((value) => expect.closeTo(value, 6));

describe("frameOf", () => {
  describe("a box of 16 that begins at 0, with millimetres", () => {
    const frame = frameOf(cube(0, 16), cube(0, 16), millimetres);

    it("starts a millimetre before the corner, at the step the first point can be at", () => {
      expect([...frame.start]).toEqual(near([-0.001, -0.001, -0.001]));
    });

    it("steps by a millimetre", () => {
      expect([...frame.step]).toEqual(near([0.001, 0.001, 0.001]));
    });

    it("tells the decoder: the file's steps as they are, one step to the first, a step as 0.002 of the box's cells, and the start at -0.002", () => {
      expect([...frame.numbers]).toEqual(
        near([1, 1, 1, 1, 1, 1, 0.002, 0.002, 0.002, -0.002, -0.002, -0.002]),
      );
    });
  });

  it("measures from the box's own corner and by its own side: a box of 16 that begins at 100", () => {
    const frame = frameOf(cube(100, 116), cube(100, 116), millimetres);
    expect([...frame.start, ...frame.numbers.slice(6)]).toEqual(
      near([
        -0.001, -0.001, -0.001, 0.002, 0.002, 0.002, -0.002, -0.002, -0.002,
      ]),
    );
  });

  it("makes as many steps as there can be when the file's own are too many: 4 km in millimetres, from 1000", () => {
    const frame = frameOf(cube(1000, 5000), cube(1000, 5000), {
      scale: same(0.001),
      offset: same(0.5),
    });
    const step = 4000 / MOST_STEPS;
    expect([...frame.step]).toEqual(near([step, step, step]));
    expect([...frame.numbers]).toEqual(
      near([
        0.001 / step,
        0.001 / step,
        0.001 / step,
        (0.5 - 1000) / step,
        (0.5 - 1000) / step,
        (0.5 - 1000) / step,
        (step / 4000) * 32,
        (step / 4000) * 32,
        (step / 4000) * 32,
        0,
        0,
        0,
      ]),
    );
  });

  it("keeps the file's steps when they come to exactly 2 ** 21 - 1", () => {
    const frame = frameOf(cube(0, 2_097_149), cube(0, 2_097_149), {
      scale: same(1),
      offset: same(0),
    });
    expect([...frame.step]).toEqual([1, 1, 1]);
  });

  it("makes its own steps when the file's would be one more than that", () => {
    const frame = frameOf(cube(0, 2_097_150), cube(0, 2_097_150), {
      scale: same(1),
      offset: same(0),
    });
    expect(frame.step[0]).toBeCloseTo(2_097_150 / MOST_STEPS, 9);
  });

  it("takes the box when the points are all outside of it", () => {
    const frame = frameOf(cube(0, 16), cube(20, 30), millimetres);
    expect([...frame.start]).toEqual(near([-0.001, -0.001, -0.001]));
  });

  it("takes the points' extent when it is one place inside the box", () => {
    const frame = frameOf(cube(0, 16), cube(5, 5), millimetres);
    expect([...frame.start]).toEqual(near([4.999, 4.999, 4.999]));
  });
});
