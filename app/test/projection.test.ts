import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  frustumOf,
  pastFar,
  withinDepth,
} from "../src/viewer/camera/projection.js";

/** At the origin, looking along -z, with near 1 and far 100. */
function camera(reversed: boolean): THREE.PerspectiveCamera {
  const result = new THREE.PerspectiveCamera(60, 1, 1, 100);
  (result as unknown as { _reversedDepth: boolean })._reversedDepth = reversed;
  result.updateProjectionMatrix();
  result.updateMatrixWorld();
  return result;
}

describe("a camera whose projection three has reversed", () => {
  const world = new THREE.Object3D();
  for (const reversed of [false, true]) {
    const seen = camera(reversed);
    const z = (place: number) => new THREE.Vector3(0, 0, place).project(seen).z;

    it.each([
      { place: -50, within: true, past: false },
      { place: 5, within: false, past: true },
      { place: -150, within: false, past: true },
    ])(
      `sees a point at z $place as within depth: $within, and past far: $past (reversed: ${reversed})`,
      ({ place, within, past }) => {
        expect([withinDepth(z(place), seen), pastFar(z(place), seen)]).toEqual([
          within,
          past,
        ]);
      },
    );

    const boxAlong = (from: number, to: number) =>
      new THREE.Box3(
        new THREE.Vector3(-1, -1, from),
        new THREE.Vector3(1, 1, to),
      );

    it(`keeps a node between near and far in the frustum (reversed: ${reversed})`, () => {
      const frustum = frustumOf(seen, world, new THREE.Frustum());
      expect(frustum.intersectsBox(boxAlong(-60, -50))).toBe(true);
    });

    it(`leaves a node past far out of the frustum (reversed: ${reversed})`, () => {
      const frustum = frustumOf(seen, world, new THREE.Frustum());
      expect(frustum.intersectsBox(boxAlong(-300, -200))).toBe(false);
    });
  }
  // three keeps the reversed projection in a private field: these fail if an upgrade renames it.
  it("a reversed camera keeps a point behind it out of depth, where a plain projection puts it past 1", () => {
    expect(new THREE.Vector3(0, 0, 5).project(camera(true)).z > 1).toBe(false);
  });

  it("three's own frustum of a reversed camera still holds a box past far, which is why projection.ts has its own", () => {
    const seen = camera(true);
    const box = new THREE.Box3(
      new THREE.Vector3(-1, -1, -300),
      new THREE.Vector3(1, 1, -200),
    );
    const threes = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(
        seen.projectionMatrix,
        seen.matrixWorldInverse,
      ),
    );
    expect(threes.intersectsBox(box)).toBe(true);
  });

  describe("at the edges of the depth", () => {
    it.each([
      { reversed: false, z: -1, within: true, past: false },
      { reversed: false, z: -1.001, within: false, past: false },
      { reversed: false, z: 1, within: true, past: false },
      { reversed: false, z: 1.001, within: false, past: true },
      { reversed: false, z: 0, within: true, past: false },
      { reversed: true, z: 0, within: true, past: false },
      { reversed: true, z: -0.001, within: false, past: true },
      { reversed: true, z: 1, within: true, past: false },
      { reversed: true, z: 1.001, within: false, past: false },
      { reversed: true, z: 0.5, within: true, past: false },
      { reversed: true, z: -0.5, within: false, past: true },
    ])(
      "takes z $z with reversed depth $reversed as within: $within, past far: $past",
      ({ reversed, z, within, past }) => {
        const seen = camera(reversed);
        expect([withinDepth(z, seen), pastFar(z, seen)]).toEqual([
          within,
          past,
        ]);
      },
    );
  });
});
