import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { flightBetween } from "../src/viewer/camera/flight.js";

const stand = (target: readonly number[], offset: readonly number[]) => {
  const at = new THREE.Vector3(...target);
  return { target: at, position: at.clone().add(new THREE.Vector3(...offset)) };
};
const country = stand([0, 0, 0], [100_000, -200_000, 250_000]);
const street = stand([60_000, 90_000, 5], [300, -700, 500]);

describe("flightBetween", () => {
  for (const [name, from, to] of [
    ["down", country, street],
    ["up", street, country],
    ["straight down", country, stand([0, 0, 0], [1, -2, 2.5])],
    ["across", street, stand([0, 0, 0], [-300, -700, 500])],
  ] as const) {
    it(`flying ${name}, begins at the first stand and ends at the second`, () => {
      const { at, length } = flightBetween(from, to);
      const size = from.position.distanceTo(from.target);
      expect(at(0).position.distanceTo(from.position)).toBeLessThan(
        size * 1e-6,
      );
      expect(at(0.999999).position.distanceTo(to.position)).toBeLessThan(
        to.position.distanceTo(to.target) * 1e-3,
      );
      expect(at(1).target.equals(to.target)).toBe(true);
      expect(length).toBeGreaterThan(2);
    });
  }

  it("backs off to cross the country, and comes down again", () => {
    const { at } = flightBetween(street, stand([0, 0, 0], [300, -700, 500]));
    expect(at(0.5).position.z).toBeGreaterThan(20_000);
  });

  it("never jumps: each step is small beside the distance looked from", () => {
    const { at } = flightBetween(country, street);
    for (let i = 0; i < 400; i++) {
      const [before, after] = [at(i / 400), at((i + 1) / 400)];
      expect(before.position.distanceTo(after.position)).toBeLessThan(
        before.position.distanceTo(before.target) * 0.1,
      );
    }
  });

  it("measures a flight that only zooms, with the target where it is, as the logarithm of the zoom over 1.4", () => {
    const { length, milliseconds } = flightBetween(
      stand([0, 0, 0], [0, 0, 10]),
      stand([0, 0, 0], [0, 0, 20]),
    );
    expect([length, milliseconds]).toEqual([
      expect.closeTo(Math.log(2) / 1.4, 6),
      expect.closeTo((Math.log(2) / 1.4) * 1500, 3),
    ]);
  });

  it("measures a flight across, at one size, as 2 asinh(1.4 squared times the way over 2) over 1.4", () => {
    const { length } = flightBetween(
      stand([0, 0, 0], [0, 0, 1]),
      stand([1e6, 0, 0], [0, 0, 1]),
    );
    expect(length).toBeCloseTo((2 * Math.asinh((1.4 ** 2 * 1e6) / 2)) / 1.4, 6);
  });

  it("is not a straight line from a view 1000 away to one 1 away, half a unit across", () => {
    const { at } = flightBetween(
      stand([0, 0, 0], [0, 0, 1000]),
      stand([0.5, 0, 0], [0, 0, 1]),
    );
    expect(at(0.5).target.x).toBeCloseTo(0.4995, 4);
  });

  it("is not a straight line from a view 1 away to one 1000 away, half a unit across", () => {
    const { at } = flightBetween(
      stand([0, 0, 0], [0, 0, 1]),
      stand([0.5, 0, 0], [0, 0, 1000]),
    );
    expect(at(0.5).target.x).toBeCloseTo(0.0004995, 7);
  });
});
