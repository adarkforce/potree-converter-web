import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { withDecoder } from "../src/points/decoder.js";
import { layoutOf } from "../src/points/attributeLayout.js";
import { halved, limitsOf } from "../src/viewer/device.js";
import {
  bytesOf,
  classesOf,
  geometryOf,
  sampleGeometry,
} from "../src/viewer/nodes/nodeGeometry.js";
import { attribute, frameIn, serveDecoder } from "./packedPointsFixture.js";

beforeAll(serveDecoder);

describe("geometryOf", () => {
  const ATTRIBUTES = [
    attribute("position", "int32", 12),
    attribute("intensity", "uint16", 2),
    attribute("return number", "uint8", 1),
    attribute("number of returns", "uint8", 1),
    attribute("classification", "uint8", 1),
    attribute("rgba", "uint8", 3, [0, 255]),
  ];
  const frame = frameIn(100);
  /** Two pieces of two points. */
  const load = async (forWebGL: boolean) => {
    const pieces = await Promise.all(
      [0, 2].map((first) => {
        const view = new DataView(new ArrayBuffer(40));
        [first, first + 1].forEach((i, at) => {
          [i, i + 10, i + 20].forEach((value, axis) =>
            view.setInt32(at * 20 + axis * 4, value * 1000, true),
          );
          view.setUint16(at * 20 + 12, 1000 * (i + 1), true);
          [i + 1, i + 5, i + 40, i, i * 2, i * 3].forEach((value, byte) =>
            view.setUint8(at * 20 + 14 + byte, value),
          );
        });
        return withDecoder((decoder) =>
          decoder.packPotree(
            new Uint8Array(view.buffer),
            2,
            layoutOf(ATTRIBUTES, "DEFAULT", true),
            frame,
            forWebGL,
          ),
        );
      }),
    );
    return { pieces, points: 4, frame };
  };

  it("gives the shader each attribute's own values, from all pieces", async () => {
    const geometry = geometryOf(await load(true), true);
    const valuesOf = (name: string) =>
      [0, 1, 2, 3].map((i) => geometry.getAttribute(name).getX(i));
    expect(
      ["intensity", "returnNumber", "numberOfReturns", "classification"].map(
        valuesOf,
      ),
    ).toEqual([
      [1000, 2000, 3000, 4000],
      [1, 2, 3, 4],
      [5, 6, 7, 8],
      [40, 41, 42, 43],
    ]);
    expect([...geometry.getAttribute("rgba").array]).toEqual([
      0, 0, 0, 255, 1, 2, 3, 255, 2, 4, 6, 255, 3, 6, 9, 255,
    ]);
    expect(
      [...geometry.getAttribute("position").array].map(
        (value) => +value.toFixed(3),
      ),
    ).toEqual([0, 10, 20, 1, 11, 21, 2, 12, 22, 3, 13, 23]);
  });

  it("finds each class once in several geometries that have it", async () => {
    const geometry = geometryOf(await load(true), true);
    expect(classesOf([geometry, geometry])).toEqual([40, 41, 42, 43]);
  });

  it("keeps only the positions in the page once the GPU has the rest", async () => {
    const geometry = geometryOf(await load(true), true);
    expect(bytesOf(geometry)).toBe(18_000 + 4 * 36); // what every node counts for, and its four positions
    for (const entry of Object.values(geometry.attributes)) {
      const buffer =
        "isInterleavedBufferAttribute" in entry ? entry.data : entry;
      (buffer as unknown as { onUploadCallback(): void }).onUploadCallback();
    }
    expect(geometry.getAttribute("rgba").array.length).toBe(0);
    expect(
      (
        geometry.getAttribute("intensity") as unknown as {
          data: { array: { length: number } };
        }
      ).data.array.length,
    ).toBe(0);
    expect(geometry.getAttribute("position").array.length).toBe(12);
  });

  it("for WebGPU, keeps the intensities of the first node in the page", async () => {
    const first = sampleGeometry(await load(false), true, true);
    expect([...first.getAttribute("intensity").array]).toEqual([
      1000, 2000, 3000, 4000,
    ]);
  });

  it("for WebGPU, keeps all the classes of a node in the page", async () => {
    const first = sampleGeometry(await load(false), true, true);
    expect(classesOf([first])).toEqual([40, 41, 42, 43]);
  });

  it("gives the shader the positions of a single piece as they are", async () => {
    const loaded = await load(true);
    const [piece] = loaded.pieces as unknown as {
      vertices: { places: Float32Array };
    }[];
    const geometry = geometryOf({ ...loaded, pieces: [piece] } as never, false);
    expect(geometry.getAttribute("position").array).toBe(
      piece!.vertices.places,
    );
  });

  it("gives the shader no colours when the cloud has none", async () => {
    const geometry = geometryOf(await load(true), false);
    expect(geometry.getAttribute("rgba")).toBeUndefined();
  });

  it("gives the shader colours that go from 0 to 1", async () => {
    const geometry = geometryOf(await load(true), true);
    expect(geometry.getAttribute("rgba").normalized).toBe(true);
  });

  it("for WebGPU, keeps no intensities in the page for a node that is not the first", async () => {
    const other = sampleGeometry(await load(false), true, false);
    expect(other.getAttribute("intensity")).toBeUndefined();
  });

  it("finds no classes in a geometry that has none", () => {
    expect(classesOf([new THREE.BufferGeometry()])).toEqual([]);
  });

  it("counts a node that the GPU does not keep for the page's objects and its positions", async () => {
    const geometry = geometryOf(await load(true), true);
    expect(bytesOf(geometry, false)).toBe(18_000 + 4 * 12);
  });

  it("for WebGPU, has no positions in the sample of a node without points", () => {
    expect(
      sampleGeometry(
        { pieces: [], points: 0, frame },
        true,
        false,
      ).getAttribute("position").count,
    ).toBe(0);
  });
});

describe("limitsOf", () => {
  it("leaves every device with a picture, however little it has and however often it gives up", () => {
    for (const memory of [0.25, 1, 4, 8, undefined]) {
      for (const touch of [true, false]) {
        let limits = limitsOf({ memory, cores: 2, touch });
        for (let i = 0; i < 6; i++) {
          expect(limits.points.most).toBeGreaterThanOrEqual(500_000);
          expect(limits.points.first).toBeLessThanOrEqual(limits.points.most);
          expect(limits.pixels).toBeGreaterThanOrEqual(1e6);
          limits = halved(limits);
        }
      }
    }
  });
});
