import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { pickPoint } from "../src/viewer/picking/pickPoint.js";
import { PointDiscs } from "../src/viewer/appearance/pointDiscs.js";

function cameraAt(aspect: number): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(50, aspect, 0.1, 1e6);
  camera.up.set(0, 0, 1);
  return camera;
}

describe("pickPoint", () => {
  /** A node at (100, 0, 0) of a cloud that is itself at (0, 50, 0), seen from above. */
  function cloudOf(
    ...points: readonly (readonly [number, number, number])[]
  ): Parameters<typeof pickPoint>[0] {
    const geometry = new THREE.BufferGeometry().setAttribute(
      "position",
      new THREE.Float32BufferAttribute(points.flat(), 3),
    );
    const sceneNode = new THREE.Points(geometry);
    sceneNode.matrixWorld.makeTranslation(100, 50, 0);
    const boundingSphere = new THREE.Sphere(new THREE.Vector3(105, 5, 5), 20);
    const boundingBox = new THREE.Box3(
      new THREE.Vector3(100, 0, 0),
      new THREE.Vector3(110, 10, 10),
    );
    return {
      cloud: { matrixWorld: new THREE.Matrix4().makeTranslation(0, 50, 0) },
      drawn: [{ sceneNode, boundingSphere, boundingBox, name: "r", level: 0 }],
    } as unknown as Parameters<typeof pickPoint>[0];
  }
  const down = new THREE.Ray(
    new THREE.Vector3(105, 55, 100),
    new THREE.Vector3(0, 0, -1),
  );
  const pick = (cloud: Parameters<typeof pickPoint>[0], radius = 0.02) =>
    pickPoint(
      cloud,
      down,
      new PointDiscs({
        camera: cameraAt(1),
        height: 800,
        pixelRatio: 1,
        spacing: {
          radii: new Map([["r", radius]]),
          largest: new Map([["r", radius]]),
        },
        size: 1,
        minSize: 1,
        maxSize: 50,
      }),
    )?.point.toArray();

  it("returns the point in the scene's coordinates", () => {
    expect(pick(cloudOf([0, 0, 0], [5, 5, 2], [9, 9, 9]))).toEqual([
      105, 55, 2,
    ]);
  });

  it("prefers the nearest surface, and on it the point closest to the cursor", () => {
    expect(
      pick(cloudOf([5, 5, 0], [5.2, 5, 10], [5.05, 5, 9.9]))?.map(
        (value) => +value.toFixed(3),
      ),
    ).toEqual([105.05, 55, 9.9]);
  });

  /** 13 pixels from the cursor. */
  const aside = () => cloudOf([6.5, 5, 0]);

  it("misses a point whose small disc is away from the cursor", () => {
    expect(pick(aside())).toBeUndefined();
  });

  it("finds a point whose large disc reaches the cursor, however far its centre is", () => {
    expect(pick(aside(), 2)).toEqual([106.5, 55, 0]);
  });

  it("finds nothing next to empty space or behind the camera", () => {
    expect(pick(cloudOf([0, 0, 0], [5, 5, 150]))).toBeUndefined();
  });
});

describe("pickPoint with discs of chosen sizes", () => {
  type Seen = Parameters<typeof pickPoint>[0];
  type Positions = readonly (readonly [number, number, number])[];

  /** Nodes with their points, in a cloud at the origin; each node has a bounding sphere of its own. */
  function seen(
    ...nodes: readonly {
      points?: Positions;
      sphere?: THREE.Sphere;
      name?: string;
    }[]
  ): Seen {
    const drawn = nodes.map(({ points, sphere, name }) => {
      const geometry = new THREE.BufferGeometry();
      if (points)
        geometry.setAttribute(
          "position",
          new THREE.Float32BufferAttribute(points.flat(), 3),
        );
      return {
        name: name ?? "r",
        level: 0,
        sceneNode: points ? new THREE.Points(geometry) : undefined,
        boundingSphere:
          sphere ?? new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e6),
        boundingBox: new THREE.Box3(),
      };
    });
    return { cloud: { matrixWorld: new THREE.Matrix4() }, drawn } as never;
  }
  /** Discs of one radius for every point, and the same largest; a pixel is `pixel` wide at a distance of 1. */
  const discsOf = (radius: number, pixel = 1e-6) =>
    ({
      pixelAtOne: pixel,
      largestRadius: () => radius,
      radius: () => radius,
    }) as unknown as PointDiscs;
  const along = new THREE.Ray(
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, 1),
  );
  const pickAt = (cloud: Seen, discs = discsOf(0.25), ray = along) =>
    pickPoint(cloud, ray, discs)?.point.toArray();
  const points = (...list: Positions) => seen({ points: list });

  it("finds the point of a node among nodes that have no points loaded or no position", () => {
    const noPosition = new THREE.Points(new THREE.BufferGeometry());
    const cloud = seen({}, { points: [[0, 0, 5]] });
    (cloud.drawn as unknown as { sceneNode: THREE.Points }[]).unshift({
      sceneNode: noPosition,
      boundingSphere: new THREE.Sphere(new THREE.Vector3(), 1e6),
    } as never);
    expect(pickAt(cloud)).toEqual([0, 0, 5]);
  });

  it("finds a point of a node whose sphere is just inside the ray's reach, widened by a tenth of the far side", () => {
    // The sphere is 1 wide and 100 away; it is widened by 0.1 times 101, to 11.1.
    const sphere = new THREE.Sphere(new THREE.Vector3(11, 0, 100), 1);
    expect(
      pickAt(seen({ points: [[0, 0, 5]], sphere }), discsOf(0, 0.1 / 6)),
    ).toEqual([0, 0, 5]);
  });

  it("misses a point of a node whose sphere is just outside the ray's reach", () => {
    const sphere = new THREE.Sphere(new THREE.Vector3(11.2, 0, 100), 1);
    expect(
      pickAt(seen({ points: [[0, 0, 5]], sphere }), discsOf(0, 0.1 / 6)),
    ).toBeUndefined();
  });

  it("misses a point exactly at the ray's origin", () => {
    expect(pickAt(points([0, 0, 0]))).toBeUndefined();
  });

  it("finds a point whose distance from the ray is exactly the radius of its disc", () => {
    expect(pickAt(points([0.5, 0, 10]), discsOf(0.5))).toEqual([0.5, 0, 10]);
  });

  it("finds a point whose disc is a tenth of its depth wide because of the tolerance, with discs of no size", () => {
    // 6 pixels of 0.01 at a depth of 10 are 0.6.
    expect(pickAt(points([0.5, 0, 10]), discsOf(0, 0.01))).toEqual([
      0.5, 0, 10,
    ]);
  });

  describe("with a ray at a slant", () => {
    const slant = new THREE.Ray(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(2 / 3, 1 / 3, 2 / 3),
    );

    it("finds a point on the ray, in front of the origin", () => {
      expect(pickAt(points([20, 10, 20]), discsOf(0.05), slant)).toEqual([
        20, 10, 20,
      ]);
    });

    it("misses a point a metre aside from the ray", () => {
      const aside = Math.SQRT1_2;
      expect(
        pickAt(points([20 + aside, 10, 20 - aside]), discsOf(0.05), slant),
      ).toBeUndefined();
    });
  });

  it("gives the disc of each point its place in the node and its depth", () => {
    const radius = vi.fn(
      (_node: unknown, _x: number, _y: number, _z: number, _depth: number) =>
        0.25,
    );
    pickAt(
      points([1, 2, 3]),
      {
        pixelAtOne: 1e-6,
        largestRadius: () => 0.25,
        radius,
      } as unknown as PointDiscs,
      new THREE.Ray(new THREE.Vector3(1, 2, 0), new THREE.Vector3(0, 0, 1)),
    );
    expect(
      radius.mock.calls.map(([, x, y, z, depth]) => [x, y, z, depth]),
    ).toEqual([[1, 2, 3, 3]]);
  });

  it("takes the point on the nearest surface that is closest to the ray, though another was found before it", () => {
    expect(pickAt(points([0, 0, 10], [0.1, 0, 10.5]))).toEqual([0, 0, 10]);
  });

  it("takes the first of two points that are as close to the ray, on the same surface", () => {
    expect(
      pickAt(points([0.1, 0, 10], [-0.1, 0, 10]))?.map((v) => +v.toFixed(3)),
    ).toEqual([0.1, 0, 10]);
  });

  it("keeps a point exactly four radii behind the nearest one, on its surface, and takes it when it is closer to the ray", () => {
    expect(pickAt(points([0.1, 0, 10], [0, 0, 11]))).toEqual([0, 0, 11]);
  });

  it("weighs how far a point is from the ray by its depth", () => {
    expect(
      pickAt(points([0.1, 0, 10], [0.1, 0, 10.5]))?.map((v) => +v.toFixed(3)),
    ).toEqual([0.1, 0, 10.5]);
  });

  it("leaves out a point more than four radii behind the nearest one", () => {
    expect(
      pickAt(points([0.1, 0, 10], [0, 0, 12]))?.map((v) => +v.toFixed(3)),
    ).toEqual([0.1, 0, 10]);
  });

  it("misses a point that is inside the largest disc of its node but outside its own", () => {
    const discs = {
      pixelAtOne: 1e-6,
      largestRadius: () => 0.5,
      radius: () => 0.1,
    } as unknown as PointDiscs;
    expect(pickAt(points([0.3, 0, 10]), discs)).toBeUndefined();
  });

  it("measures the surface by the disc of the first point found at the nearest depth", () => {
    const radii = [0.25, 0.15, 0.25];
    const discs = {
      pixelAtOne: 1e-6,
      largestRadius: () => 0.25,
      radius: () => radii.shift()!,
    } as unknown as PointDiscs;
    expect(
      pickAt(points([0.1, 0, 10], [-0.1, 0, 10], [0, 0, 11]), discs),
    ).toEqual([0, 0, 11]);
  });
});
