import { describe, expect, it } from "vitest";
import { lookAgain, nearestExact } from "../src/viewer/picking/exactPoint.js";
import type { Triple } from "../src/points/frame.js";

const grid = {
  scale: [0.001, 0.001, 0.001],
  offset: [500_000, 4_500_000, 100],
} as const;

/** Words as the decoder packs them (frame.rs), for whole numbers of the file. */
function packed(
  frame: ReturnType<typeof lookAgain>["frame"],
  wholes: readonly Triple[],
) {
  const words = new Uint32Array(wholes.length * 3);
  wholes.forEach((whole, i) => {
    const [x, y, z] = whole.map((value, axis) =>
      Math.min(
        Math.max(
          Math.round(value * frame.numbers[axis]! + frame.numbers[3 + axis]!),
          0,
        ),
        2 ** 21 - 1,
      ),
    );
    words[i * 3] = (x! | (y! << 21)) >>> 0;
    words[i * 3 + 1] = ((y! >>> 11) | (z! << 10)) >>> 0;
  });
  return { points: wholes.length, summary: new Uint32Array(0), words };
}

describe("the exact place of a picked point", () => {
  // A node of the Netherlands' root is about 300 km wide: it is drawn in steps of 14 cm.
  const near: Triple = [
    123_456.789 + 500_000,
    456_789.012 + 4_500_000,
    12.345 + 100,
  ];

  it("is the file's whole numbers times the scale plus the offset, not the step it is drawn at", () => {
    const { frame, half } = lookAgain(near, 300_000, grid);
    const whole: Triple = [123_456_830, 456_788_950, 12_400]; // 4 to 6 cm from where it was drawn
    const found = nearestExact(
      [packed(frame, [whole, [0, 0, 0]])],
      frame,
      near,
      half,
      grid,
    )!;
    found.forEach((value, axis) =>
      expect(value).toBe(whole[axis]! * grid.scale[axis]! + grid.offset[axis]!),
    );
  });

  it("leaves out points that were outside the box and were put on its faces", () => {
    const { frame, half } = lookAgain(near, 300_000, grid);
    expect(
      nearestExact(
        [
          packed(frame, [
            [0, 0, 0],
            [2 ** 30, 2 ** 30, 2 ** 30],
          ]),
        ],
        frame,
        near,
        half,
        grid,
      ),
    ).toBeNull();
  });

  it("keeps every step of the file in the box, even around a point of a node a thousand km wide", () => {
    const { frame, half } = lookAgain(near, 1e6, grid);
    expect([...frame.numbers.subarray(0, 3)]).toEqual([1, 1, 1]);
    for (const value of half) expect(value).toBeGreaterThan(1e6 * 2 ** -21);
  });

  describe("in a file with a grid of whole metres", () => {
    const metres = { scale: [1, 1, 1], offset: [0, 0, 0] } as const;
    const here: Triple = [1000, 2000, 3000];
    const { frame, half } = lookAgain(here, 100, metres);
    const at = (x: number, y: number, z: number): Triple => [
      here[0] + x,
      here[1] + y,
      here[2] + z,
    ];
    const search = (...offsets: Triple[]) =>
      nearestExact(
        [
          packed(
            frame,
            offsets.map((offset) => at(...offset)),
          ),
        ],
        frame,
        here,
        half,
        metres,
      );

    it("looks 64 steps around the point", () => {
      expect(half).toEqual([64, 64, 64]);
    });

    it("finds the point nearest in all three directions, not in some of them", () => {
      expect(search([20, 1, 1], [1, 20, 1], [1, 1, 20], [5, 5, 5])).toEqual([
        1005, 2005, 3005,
      ]);
    });

    it("finds the nearest of two points, however the first one is placed", () => {
      expect(search([30, 0, 0], [0, 0, 5])).toEqual([1000, 2000, 3005]);
    });

    it("keeps the first of two points at the same distance", () => {
      expect(search([3, 4, 0], [0, 0, 5])).toEqual([1003, 2004, 3000]);
    });

    it("leaves out a point outside the box that is nearer than one inside it", () => {
      expect(search([65, 0, 0], [60, 60, 60])).toEqual([1060, 2060, 3060]);
    });

    it.each([
      { axis: "x", offset: [64, 0, 0] },
      { axis: "y", offset: [0, 64, 0] },
      { axis: "z", offset: [0, 0, 64] },
      { axis: "x, on the other side", offset: [-64, 0, 0] },
    ] as const)(
      "leaves out a point exactly on a face of the box, on $axis",
      ({ offset }) => {
        expect(search(offset)).toBeNull();
      },
    );

    it.each([
      { axis: "x", offset: [63, 0, 0] },
      { axis: "y", offset: [0, 63, 0] },
      { axis: "z", offset: [0, 0, 63] },
    ] as const)(
      "finds a point one step inside a face of the box, on $axis",
      ({ offset }) => {
        expect(search(offset)).toEqual(at(offset[0], offset[1], offset[2]));
      },
    );

    it("finds the point of the second piece when the first has none left", () => {
      const first = { ...packed(frame, [at(1, 0, 0)]), points: 0 };
      expect(
        nearestExact(
          [first, packed(frame, [at(0, 2, 0)])],
          frame,
          here,
          half,
          metres,
        ),
      ).toEqual(at(0, 2, 0));
    });

    it("skips a piece drawn as vertices and reads the pieces of words", () => {
      const vertices = {
        points: 1,
        summary: new Uint32Array(0),
        vertices: {} as never,
      };
      expect(
        nearestExact(
          [vertices, packed(frame, [at(0, 0, 2)])],
          frame,
          here,
          half,
          metres,
        ),
      ).toEqual(at(0, 0, 2));
    });

    it("reads every point of a piece of six, with their words next to each other", () => {
      expect(
        search(
          [50, 0, 0],
          [50, 1, 0],
          [50, 2, 0],
          [50, 3, 0],
          [50, 4, 0],
          [2, 0, 0],
        ),
      ).toEqual(at(2, 0, 0));
    });

    it.each([0, 1, 2])(
      "finds nothing when the frame does not keep the file's steps along axis %i",
      (axis) => {
        const numbers = Float64Array.from(frame.numbers);
        numbers[axis] = 2;
        expect(
          nearestExact(
            [packed(frame, [at(1, 1, 1)])],
            { ...frame, numbers },
            here,
            half,
            metres,
          ),
        ).toBeNull();
      },
    );
  });
});
