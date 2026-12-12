import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  cornersOf,
  fitClipping,
  standFor,
  type Stand,
  type StandardView,
} from "../src/viewer/camera/framing.js";

function cameraAt(aspect: number): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(50, aspect, 0.1, 1e6);
  camera.up.set(0, 0, 1);
  return camera;
}

describe("standFor", () => {
  const clouds = {
    "a city block": cornersOf(
      new THREE.Box3(
        new THREE.Vector3(-400, -400, 0),
        new THREE.Vector3(400, 400, 150),
      ),
    ),
    "a corridor": cornersOf(
      new THREE.Box3(
        new THREE.Vector3(-3000, -10, 0),
        new THREE.Vector3(3000, 10, 8),
      ),
    ),
    "a tower": cornersOf(
      new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(5, 5, 300)),
    ),
    "a slope": Array.from(
      { length: 100 },
      (_, i) => new THREE.Vector3(i % 10, Math.floor(i / 10), (i % 10) * 2),
    ),
    "one point": [new THREE.Vector3(1, 2, 3)],
  };

  for (const [name, points] of Object.entries(clouds)) {
    for (const aspect of [0.5, 1.6]) {
      it.each(["start", "top", "front", "side"] satisfies StandardView[])(
        `holds ${name} from "%s" at aspect ${aspect}`,
        (view) => {
          const camera = cameraAt(aspect);
          const { target, position } = standFor(view, points, camera);
          camera.position.copy(position);
          camera.lookAt(target);
          camera.updateMatrixWorld();
          const seen = points.map((point) => point.clone().project(camera));
          for (const { x, y } of seen)
            expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThanOrEqual(
              0.9 + 1e-6,
            );
          // As close as it gets: one of the two directions is filled.
          const filled = (axis: "x" | "y") =>
            Math.max(...seen.map((point) => point[axis])) -
            Math.min(...seen.map((point) => point[axis]));
          if (points.length > 1)
            expect(Math.max(filled("x"), filled("y"))).toBeCloseTo(1.8, 3);
        },
      );
    }
  }

  it("looks at a slope from below", () => {
    const { position, target } = standFor(
      "start",
      clouds["a slope"],
      cameraAt(1.6),
    );
    expect(position.x).toBeLessThan(target.x); // the ground rises with x
  });
});

describe("standFor, where it stands", () => {
  const box = cornersOf(
    new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 10, 2)),
  );
  const at = (view: StandardView) => standFor(view, box, cameraAt(2));
  /** From where the camera looks, as a direction of length 1. */
  const looksFrom = ({ position, target }: Stand) =>
    position.clone().sub(target).normalize().toArray();

  it('looks at a box from above in the view "top", leaning a little towards its front', () => {
    const stand = at("top");
    expect(stand.position.toArray()).toEqual([
      expect.closeTo(5, 3),
      expect.closeTo(4.7199, 3),
      expect.closeTo(13.9083, 3),
    ]);
    expect(stand.target.toArray()).toEqual([
      expect.closeTo(5, 3),
      expect.closeTo(4.978, 3),
      expect.closeTo(0.9996, 3),
    ]);
  });

  it('looks at a box from its front in the view "front", and at the middle of its depth', () => {
    const stand = at("front");
    expect(stand.position.toArray()).toEqual([
      expect.closeTo(5, 3),
      expect.closeTo(-5.9756, 3),
      expect.closeTo(1.1279, 3),
    ]);
    expect(stand.target.toArray()).toEqual([
      expect.closeTo(5, 3),
      expect.closeTo(4.9982, 3),
      expect.closeTo(0.9084, 3),
    ]);
  });

  it('looks at a box from its right side in the view "side"', () => {
    const stand = at("side");
    expect(stand.position.toArray()).toEqual([
      expect.closeTo(15.9756, 3),
      expect.closeTo(5, 3),
      expect.closeTo(1.1279, 3),
    ]);
    expect(stand.target.toArray()).toEqual([
      expect.closeTo(5.0018, 3),
      expect.closeTo(5, 3),
      expect.closeTo(0.9084, 3),
    ]);
  });

  it('looks at a flat cloud in the view "start" from its front, turned 28 degrees and high', () => {
    const flat = [
      [0, 0],
      [4, 1],
      [2, 3],
      [5, 5],
      [1, 4],
      [3, 2],
      [6, 1],
    ].map(([x, y]) => new THREE.Vector3(x, y, 0));
    expect(
      looksFrom(standFor("start", flat, cameraAt(1.6))).map(
        (v) => +v.toFixed(4),
      ),
    ).toEqual([-0.3756, -0.7064, 0.6]);
  });
});

describe("standFor, from where the ground rises", () => {
  const places: [number, number][] = [
    [0, 0],
    [4, 1],
    [2, 3],
    [5, 5],
    [1, 4],
    [3, 2],
    [6, 1],
  ];
  /** Where the camera looks from, in the view "start", at a plane that rises as `height` says over these points. */
  const looksFrom = (height: (x: number, y: number) => number) => {
    const points = places.map(
      ([x, y]) => new THREE.Vector3(x, y, height(x, y)),
    );
    const { position, target } = standFor("start", points, cameraAt(1.6));
    return position
      .sub(target)
      .normalize()
      .toArray()
      .map((v) => +v.toFixed(4));
  };

  it("looks from the front at a plane that falls away from the front, since from there it is not a slope", () => {
    expect(looksFrom((_, y) => 3 - 0.3 * y)).toEqual([0.3756, 0.7064, 0.6]);
  });

  it("looks from the side where a plane rises along x and not along y", () => {
    expect(looksFrom((x) => 0.5 * x)).toEqual([-0.7064, 0.3756, 0.6]);
  });

  it("looks from where a plane rising along x and falling along y rises, with its height as the only offset", () => {
    expect(looksFrom((x, y) => 0.4 * x - 0.3 * y + 7)).toEqual([
      -0.3397, 0.7243, 0.6,
    ]);
  });

  it("takes a plane that rises 0.14 for level, as one that has no slope", () => {
    expect(looksFrom((x) => 0.14 * x)).toEqual([-0.3756, -0.7064, 0.6]);
  });

  it("takes a plane that rises 0.16 for a slope", () => {
    expect(looksFrom((x) => 0.16 * x)).toEqual([-0.7064, 0.3756, 0.6]);
  });

  it("takes points on one line, even a steep one, for a cloud with no slope", () => {
    const line = Array.from(
      { length: 50 },
      (_, i) => new THREE.Vector3(1e5 + i / 3, 3e5 + i * 0.7, i * 0.9),
    );
    const { position, target } = standFor("start", line, cameraAt(1.6));
    expect(
      position
        .sub(target)
        .normalize()
        .toArray()
        .map((v) => +v.toFixed(4)),
    ).toEqual([-0.3756, -0.7064, 0.6]);
  });

  it("measures the slope of points that go along a diagonal as it is, not smaller", () => {
    const along = Array.from(
      { length: 10 },
      (_, i) => new THREE.Vector3(i, i + (i % 3) * 0.3, 0.2 * i),
    );
    const { position, target } = standFor("start", along, cameraAt(1.6));
    expect(
      position
        .sub(target)
        .normalize()
        .toArray()
        .map((v) => +v.toFixed(4)),
    ).toEqual([-0.7064, 0.3756, 0.6]);
  });
});

describe("fitClipping", () => {
  const box = new THREE.Box3(
    new THREE.Vector3(-50, -50, -5),
    new THREE.Vector3(50, 50, 5),
  );
  it.each([
    [0, 0, 0],
    [0, -60, 0],
    [1000, 2000, 500],
    [49, 49, 4],
  ])("keeps the cloud between the planes from %s, %s, %s", (x, y, z) => {
    const camera = cameraAt(1);
    camera.position.set(x, y, z);
    fitClipping(camera, box, Math.max(box.distanceToPoint(camera.position), 2));
    const farthest = Math.max(
      ...cornersOf(box).map((corner) => corner.distanceTo(camera.position)),
    );
    expect(camera.far).toBeGreaterThanOrEqual(farthest);
    expect(camera.near).toBeGreaterThan(0);
    expect(camera.near).toBeLessThanOrEqual(
      Math.max(box.distanceToPoint(camera.position), 0.02),
    );
  });

  it("shows the ground in front of the camera in a cloud as large as a country", () => {
    const camera = cameraAt(1);
    camera.position.set(0, 0, 100);
    fitClipping(
      camera,
      new THREE.Box3(
        new THREE.Vector3(-5e5, -5e5, -2000),
        new THREE.Vector3(5e5, 5e5, 2000),
      ),
      3,
    );
    expect(camera.near).toBeLessThan(3);
    expect(camera.far).toBeGreaterThan(7e5);
  });

  describe("when the planes were set before", () => {
    const fitted = () => {
      const camera = cameraAt(1);
      camera.position.set(0, -200, 0);
      fitClipping(camera, box, 150);
      return camera;
    };

    it("builds the projection from the planes it sets", () => {
      const camera = fitted();
      const fresh = new THREE.PerspectiveCamera(50, 1, camera.near, camera.far);
      expect(camera.projectionMatrix.toArray()).toEqual(
        fresh.projectionMatrix.toArray(),
      );
    });

    it("keeps planes that are within 1 percent of the ones it would set", () => {
      const camera = fitted();
      const [near, far] = [camera.near * 1.005, camera.far * 0.995];
      [camera.near, camera.far] = [near, far];
      fitClipping(camera, box, 150);
      expect([camera.near, camera.far]).toEqual([near, far]);
    });

    it("sets the planes again when the near one is 2 percent off", () => {
      const camera = fitted();
      const [near, far] = [camera.near, camera.far];
      camera.near *= 1.02;
      fitClipping(camera, box, 150);
      expect([camera.near, camera.far]).toEqual([near, far]);
    });

    it("sets the planes again when the far one is 2 percent off", () => {
      const camera = fitted();
      const [near, far] = [camera.near, camera.far];
      camera.far *= 1.02;
      fitClipping(camera, box, 150);
      expect([camera.near, camera.far]).toEqual([near, far]);
    });
  });
});
