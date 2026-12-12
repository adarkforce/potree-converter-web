import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { brotliCompressSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { MeshoptEncoder } from "meshoptimizer/encoder";
import { restore } from "../src/points/compact.js";
import { frameOf, type Frame, type Triple } from "../src/points/frame.js";
import {
  OUTSIDE_AT,
  RECORD_BYTES,
  withDecoder,
} from "../src/points/decoder.js";
import { layoutOf } from "../src/points/attributeLayout.js";
import { sampleOf } from "../src/points/pointSample.js";
import {
  attribute,
  frameIn,
  pack,
  randoms,
  serveDecoder,
  unpack,
} from "./packedPointsFixture.js";

/** The first decoder written for browsers, and not the one that the page uses. */
type Laz = {
  _malloc(bytes: number): number;
  readonly HEAPU8: Uint8Array;
  readonly ChunkDecoder: new () => {
    open(format: number, recordBytes: number, at: number): void;
    getPoint(to: number): void;
  };
};
const { createLazPerf } = createRequire(import.meta.url)("laz-perf") as {
  createLazPerf(): Promise<Laz>;
};

const RECORD = 30;
const FILE = readFileSync(
  new URL("../../e2e/fixtures/country/tile_1_0.copc.laz", import.meta.url),
);
/** Its first node. */
const [AT, SIZE, POINTS] = [117_060, 126_535, 8498];
const NODE = new Uint8Array(FILE.subarray(AT, AT + SIZE));
/** The end of the fifth of nine layers: what a worker asks for. */
const USED =
  RECORD +
  4 +
  36 +
  [0, 1, 2, 3, 4].reduce(
    (sum, layer) =>
      sum + new DataView(NODE.buffer).getUint32(RECORD + 4 + layer * 4, true),
    0,
  );
const on = () => {};

beforeAll(serveDecoder);

const decodeNode = (
  bytes: Uint8Array,
  points: number,
  recordBytes: number,
  goOn: () => void,
) =>
  withDecoder((decoder) => {
    decoder.decodeCopc(bytes, points, recordBytes, 6, goOn);
    return decoder.records(points);
  });

async function byLazPerf(): Promise<Uint8Array> {
  const laz = await createLazPerf();
  const [source, record] = [laz._malloc(SIZE), laz._malloc(RECORD)];
  laz.HEAPU8.set(NODE, source);
  const decoder = new laz.ChunkDecoder();
  decoder.open(6, RECORD, source);
  const result = new Uint8Array(POINTS * RECORD_BYTES);
  for (let i = 0; i < POINTS; i++) {
    decoder.getPoint(record);
    const point = laz.HEAPU8.subarray(record, record + RECORD);
    result.set([...point.subarray(0, 15), point[16]!], i * RECORD_BYTES);
  }
  return result;
}

/** Each record as text, in an order that says nothing about theirs. */
const recordsIn = (bytes: Uint8Array) =>
  Array.from({ length: bytes.length / RECORD_BYTES }, (_, i) =>
    Buffer.from(
      bytes.subarray(i * RECORD_BYTES, (i + 1) * RECORD_BYTES),
    ).toString("hex"),
  ).sort();

it("is the module that was built from the sources listed next to it", () => {
  const file = (name: string) =>
    readFileSync(new URL(`../src/points/${name}`, import.meta.url));
  expect(file("points.sources").toString()).toContain(
    `${createHash("sha256").update(file("points.wasm")).digest("hex")}  app/src/points/points.wasm`,
  );
});

describe("the decoder of COPC nodes", () => {
  it("finds what laz-perf finds, from the first five layers alone", async () => {
    expect(USED).toBeLessThan(SIZE);
    const decoded = await decodeNode(
      NODE.subarray(0, USED),
      POINTS,
      RECORD,
      on,
    );
    expect(recordsIn(decoded)).toEqual(recordsIn(await byLazPerf()));
  });

  it("puts points next to each other that are near each other", async () => {
    /** The mean area that 1,024 points in a row cover, seen from above. */
    const area = (records: Uint8Array) => {
      const places = new Int32Array(records.slice().buffer);
      let sum = 0;
      for (let page = 0; page + 1024 <= POINTS; page += 1024) {
        const sides = [0, 1].map((axis) => {
          const values = Array.from(
            { length: 1024 },
            (_, i) => places[(page + i) * 4 + axis]!,
          );
          return Math.max(...values) - Math.min(...values);
        });
        sum += sides[0]! * sides[1]!;
      }
      return sum;
    };
    expect(area(await decodeNode(NODE, POINTS, RECORD, on))).toBeLessThan(
      area(await byLazPerf()) / 2,
    );
  });

  it("stops in the middle of a node that nobody waits for any more, and goes on with the next one", async () => {
    let looks = 0;
    await expect(
      decodeNode(NODE, POINTS, RECORD, () => {
        if (++looks === 3) throw new Error("enough");
      }),
    ).rejects.toThrow("enough");
    expect(looks).toBe(3);
    expect((await decodeNode(NODE, POINTS, RECORD, on)).length).toBe(
      POINTS * RECORD_BYTES,
    );
  });

  it("starts again after a node that there is no memory for, also for one that waits already", async () => {
    const huge = {
      length: 4e9,
      buffer: NODE.buffer,
      byteOffset: NODE.byteOffset,
    } as Uint8Array;
    const [refused, next] = [
      decodeNode(huge, POINTS, RECORD, on),
      decodeNode(NODE, POINTS, RECORD, on),
    ];
    await expect(refused).rejects.toThrow("cannot be decoded");
    expect((await next).length).toBe(POINTS * RECORD_BYTES);
  });

  it("refuses a node whose own count of points is not the one that the index says", async () => {
    await expect(decodeNode(NODE, POINTS + 1, RECORD, on)).rejects.toThrow(
      "does not have the points that the index says",
    );
  });

  it("refuses a node that ends 1 byte before its count of points does", async () => {
    await expect(
      decodeNode(NODE.subarray(0, RECORD + 3), POINTS, RECORD, on),
    ).rejects.toThrow("does not have the points that the index says");
  });

  it("takes a node that ends with its count of points as having the points, and finds that it cannot decode them", async () => {
    await expect(
      decodeNode(NODE.subarray(0, RECORD + 4), POINTS, RECORD, on),
    ).rejects.toThrow("A node cannot be decoded.");
  });

  it("keeps the crash of the module as the cause of the refusal", async () => {
    const huge = {
      length: 4e9,
      buffer: NODE.buffer,
      byteOffset: NODE.byteOffset,
    } as Uint8Array;
    await expect(decodeNode(huge, POINTS, RECORD, on)).rejects.toMatchObject({
      cause: expect.any(WebAssembly.RuntimeError),
    });
  });

  it("says that a damaged node is damaged, or makes points of it, and works afterwards", async () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return Math.floor((seed / 2 ** 32) * below);
    };
    let refused = 0;
    for (let i = 0; i < 60; i++) {
      const damaged = NODE.slice();
      const from = i % 3 === 0 ? random(RECORD + 40) : random(USED);
      for (let byte = from; byte < from + 1 + random(200); byte++)
        damaged[byte] = random(256);
      const result = await decodeNode(
        damaged.subarray(0, i % 2 ? SIZE : random(USED)),
        POINTS,
        RECORD,
        on,
      ).catch((error: unknown) => String(error));
      if (typeof result === "string") {
        refused++;
        expect(result).toMatch(/cannot be decoded|does not have the points/);
      } else expect(result.length).toBe(POINTS * RECORD_BYTES);
    }
    expect(refused).toBeGreaterThan(20);
    expect(recordsIn(await decodeNode(NODE, POINTS, RECORD, on))).toEqual(
      recordsIn(await byLazPerf()),
    );
  });
});

describe("the decoder, packing COPC nodes", () => {
  it("gives each point to exactly one of the boxes around it, on the file's own grid", async () => {
    const records = await decodeNode(NODE, POINTS, RECORD, on);
    const view = new DataView(records.buffer);
    const header = new DataView(FILE.buffer, FILE.byteOffset);
    const [scale, offset] = [131, 155].map(
      (at) =>
        [0, 8, 16].map((axis) =>
          header.getFloat64(at + axis, true),
        ) as unknown as Triple,
    ) as [Triple, Triple];
    const placeOf = (i: number) =>
      [0, 4, 8].map((at) => view.getInt32(i * RECORD_BYTES + at, true));
    const all = Array.from({ length: POINTS }, (_, i) => placeOf(i));
    const middle = [0, 1, 2].map(
      (axis) =>
        all.map((place) => place[axis]!).toSorted((a, b) => a - b)[
          POINTS >> 1
        ]!,
    );
    const found: string[] = [];
    let boxes = 0;
    for (let octant = 0; octant < 8; octant++) {
      const high = [octant & 4, octant & 2, octant & 1];
      const min = middle.map((value, axis) =>
        high[axis] ? value : value - 200_000,
      ) as unknown as Triple;
      const max = min.map((value) => value + 200_000) as unknown as Triple;
      const inFile = (corner: Triple) =>
        corner.map(
          (value, axis) => value * scale[axis]! + offset[axis]!,
        ) as unknown as Triple;
      const box = { min: inFile(min), max: inFile(max) };
      const frame = frameOf(box, box, { scale, offset });
      const packed = await withDecoder((decoder) => {
        decoder.putRecords(records);
        return decoder.packRecords(frame, min, max, false);
      });
      if (packed.points > 0) boxes++;
      for (let i = 0; i < packed.points; i++) {
        const { place, other } = unpack(packed, frame, false, i);
        found.push(
          [
            ...place.map((value, axis) =>
              Math.round(
                (value + box.min[axis]! - offset[axis]!) / scale[axis]!,
              ),
            ),
            ...other,
          ].join(),
        );
      }
    }
    const expected = all.map((place, i) =>
      [
        ...place,
        view.getUint16(i * RECORD_BYTES + 12, true),
        records[i * RECORD_BYTES + 15],
        records[i * RECORD_BYTES + 14]! & 15,
        records[i * RECORD_BYTES + 14]! >> 4,
      ].join(),
    );
    expect(boxes).toBeGreaterThan(3);
    expect(found.toSorted()).toEqual(expected.toSorted());
  });
});

describe("the decoder, packing nodes of Potree octrees", () => {
  const COUNT = 2500;
  const random = randoms(2);
  const upTo = (most: number) => Math.floor(random() * (most + 1));
  const points = Array.from({ length: COUNT }, () => ({
    place: [upTo(400_000), 1000 + upTo(300_000), upTo(700)] as const,
    colour: [upTo(65_535), upTo(65_535), upTo(65_535)] as const,
    intensity: upTo(65_535),
    returns: upTo(15),
    of: upTo(15),
    classification: upTo(255),
    time: random(),
  }));
  const ATTRIBUTES = [
    attribute("position", "int32", 12),
    attribute("intensity", "uint16", 2),
    attribute("return number", "uint8", 1),
    attribute("gps-time", "double", 8),
    attribute("number of returns", "uint8", 1),
    attribute("classification", "uint8", 1),
    attribute("rgba", "uint16", 6, [
      [0, 0, 0],
      [65_535, 65_535, 65_535],
    ]),
  ];
  const SIDE = 500;
  const frame: Frame = frameIn(SIDE);

  /** `size`: of a point. It has 31 bytes, and zeros up to there. */
  const plain = (size = 31) => {
    const view = new DataView(new ArrayBuffer(COUNT * size));
    points.forEach(
      ({ place, colour, intensity, returns, of, classification, time }, i) => {
        const at = i * size;
        place.forEach((value, axis) =>
          view.setInt32(at + axis * 4, value, true),
        );
        view.setUint16(at + 12, intensity, true);
        view.setUint8(at + 14, returns);
        view.setFloat64(at + 15, time, true);
        view.setUint8(at + 23, of);
        view.setUint8(at + 24, classification);
        colour.forEach((value, i) =>
          view.setUint16(at + 25 + i * 2, value, true),
        );
      },
    );
    return new Uint8Array(view.buffer);
  };
  /** Bit by bit, x in the lowest one. */
  const woven = (values: readonly number[], bits: number) => {
    let code = 0n;
    for (let bit = 0; bit < bits; bit++)
      values.forEach((value, i) => {
        code |= BigInt((value >>> bit) & 1) << BigInt(bit * 3 + i);
      });
    return code;
  };
  /** One attribute after the other. A place has the codes of its upper halves and then of its lower ones. */
  const compressed = () => {
    const view = new DataView(
      new ArrayBuffer(COUNT * (16 + 2 + 1 + 8 + 1 + 1 + 8)),
    );
    points.forEach(
      ({ place, colour, intensity, returns, of, classification, time }, i) => {
        view.setBigUint64(
          i * 16,
          woven(
            place.map((value) => value >>> 16),
            16,
          ),
          true,
        );
        view.setBigUint64(
          i * 16 + 8,
          woven(
            place.map((value) => value & 0xffff),
            16,
          ),
          true,
        );
        view.setUint16(COUNT * 16 + i * 2, intensity, true);
        view.setUint8(COUNT * 18 + i, returns);
        view.setFloat64(COUNT * 19 + i * 8, time, true);
        view.setUint8(COUNT * 27 + i, of);
        view.setUint8(COUNT * 28 + i, classification);
        view.setBigUint64(COUNT * 29 + i * 8, woven(colour, 16), true);
      },
    );
    return new Uint8Array(brotliCompressSync(new Uint8Array(view.buffer)));
  };

  const meshopt = async () => {
    await MeshoptEncoder.ready;
    return MeshoptEncoder.encodeVertexBufferLevel(plain(32), COUNT, 32, 1, 1);
  };

  it("reads nodes in meshopt, whose points have zeros up to a multiple of four bytes, as it does plain ones", async () => {
    const layout = layoutOf(ATTRIBUTES, "MESHOPT", true);
    const bytes = await meshopt();
    const points = (await restore(bytes, COUNT, layout.allBytes))!;
    const [packed, expected] = await withDecoder(
      (decoder) =>
        [
          decoder.packPotree(points, COUNT, layout, frame, false),
          decoder.packPotree(
            plain(),
            COUNT,
            layoutOf(ATTRIBUTES, "DEFAULT", true),
            frame,
            false,
          ),
        ] as const,
    );
    expect(packed).toEqual(expected);
    expect(
      await restore(
        bytes.subarray(0, bytes.length >> 1),
        COUNT,
        layout.allBytes,
      ),
    ).toBeNull();
  });

  for (const [name, bytes, isCompressed] of [
    ["plain", plain(), false],
    ["compressed", compressed(), true],
  ] as const) {
    it.each([true, false])(
      `keeps every place and attribute of a ${name} node, with colours: %s`,
      async (coloured) => {
        const layout = layoutOf(
          ATTRIBUTES,
          isCompressed ? "BROTLI" : "DEFAULT",
          coloured,
        );
        const [packed, forWebGL] = await withDecoder(
          (decoder) =>
            [
              decoder.packPotree(bytes, COUNT, layout, frame, false),
              decoder.packPotree(bytes, COUNT, layout, frame, true),
            ] as const,
        );
        if (!("vertices" in forWebGL)) throw new Error("These are for WebGPU.");
        const { places, others, colours } = forWebGL.vertices;
        points.forEach(
          ({ place, colour, intensity, returns, of, classification }, i) => {
            const found = unpack(packed, frame, coloured, i);
            expect(
              found.place.map((value) => Math.round(value * 1000)),
            ).toEqual(place);
            expect(found.other).toEqual([
              intensity,
              classification,
              returns,
              of,
            ]);
            expect([...others.subarray(i * 4, i * 4 + 4)]).toEqual(found.other);
            expect(
              [...places.subarray(i * 3, i * 3 + 3)].every(
                (value, axis) => Math.abs(value - found.place[axis]!) < 1e-4,
              ),
            ).toBe(true);
            if (!coloured) return;
            const [red, green, blue] = colour.map((value) => value >> 8) as [
              number,
              number,
              number,
            ];
            expect(found.colour).toBe(
              (red | (green << 8) | (blue << 16)) >>> 0,
            );
            expect(colours[i]).toBe(
              (red | (green << 8) | (blue << 16) | 0xff000000) >>> 0,
            );
          },
        );
        expect(colours.length).toBe(coloured ? COUNT : 0);
        const classes = new Set(
          points.map(({ classification }) => classification),
        );
        for (let value = 0; value < 256; value++)
          expect((packed.summary[8 + (value >> 5)]! >>> (value & 31)) & 1).toBe(
            classes.has(value) ? 1 : 0,
          );
      },
    );

    it(`says that a ${name} node with too few bytes is damaged, and goes on with the next one`, async () => {
      const layout = layoutOf(
        ATTRIBUTES,
        isCompressed ? "BROTLI" : "DEFAULT",
        true,
      );
      await expect(
        withDecoder((decoder) =>
          decoder.packPotree(
            bytes.subarray(0, bytes.length >> 1),
            COUNT,
            layout,
            frame,
            false,
          ),
        ),
      ).rejects.toThrow("cannot be decoded");
      expect(
        (
          await withDecoder((decoder) =>
            decoder.packPotree(bytes, COUNT, layout, frame, false),
          )
        ).points,
      ).toBe(COUNT);
    });
  }

  it("counts the points that bounds too narrow would move onto a face, and the node's own box keeps every one of them", async () => {
    // Another converter's metadata can say that no point is below 35 cm.
    const grid = { scale: [0.001, 0.001, 0.001], offset: [0, 0, 0] } as const;
    const box = { min: [0, 0, 0], max: [SIDE, SIDE, SIDE] } as const;
    const narrow = frameOf(
      box,
      { min: [0, 0, 0.35], max: [SIDE, SIDE, SIDE] },
      grid,
    );
    const own = frameOf(box, box, grid);
    const layout = layoutOf(ATTRIBUTES, "DEFAULT", false);
    const [moved, kept] = await withDecoder(
      (decoder) =>
        [
          decoder.packPotree(plain(), COUNT, layout, narrow, false),
          decoder.packPotree(plain(), COUNT, layout, own, false),
        ] as const,
    );
    const below = points.filter(({ place }) => place[2] < 349).length;
    expect(below).toBeGreaterThan(0);
    expect(moved.summary[OUTSIDE_AT]).toBe(below);
    expect(kept.summary[OUTSIDE_AT]).toBe(0);
    points.forEach(({ place }, i) =>
      expect(
        unpack(kept, own, false, i).place.map((value) =>
          Math.round(value * 1000),
        ),
      ).toEqual(place),
    );
  });

  it("spreads intensities of another kind over 16 bits", async () => {
    const layout = layoutOf(
      [
        attribute("position", "int32", 12),
        attribute("intensity", "float", 4, [-1, 3]),
      ],
      "DEFAULT",
      false,
    );
    const view = new DataView(new ArrayBuffer(32));
    [-1, 1].forEach((value, i) => view.setFloat32(i * 16 + 12, value, true));
    const packed = await withDecoder((decoder) =>
      decoder.packPotree(new Uint8Array(view.buffer), 2, layout, frame, false),
    );
    expect([0, 1].map((i) => unpack(packed, frame, false, i).other[0])).toEqual(
      [0, 32_768],
    );
  });

  it("has a sample from all of a node, whatever pieces it came in", async () => {
    const places = points.map(
      ({ place: [x, y, z] }) => [x / 1000, y / 1000, z / 1000] as const,
    );
    const pieces = await Promise.all(
      [places.slice(0, 7), places.slice(7, 1300), places.slice(1300)].map(
        (part) => pack(part, SIDE),
      ),
    );
    const sample = sampleOf(pieces, frame, 3, 150);
    expect(sample.every).toBe(17);
    expect(sample.places.length / 3).toBe(Math.ceil(COUNT / 17));
    for (let i = 0; i < sample.places.length; i++)
      expect(sample.places[i]).toBeCloseTo(
        places[Math.floor(i / 3) * 17]![i % 3]!,
        3,
      );
  });

  it("has an empty sample of a node without pieces", () => {
    expect(sampleOf([], frame, 3, 150).places).toHaveLength(0);
  });
});

describe("frameOf", () => {
  const box = (from: number, side: number) => ({
    min: [from, from, from] as Triple,
    max: [from + side, from + side, from + side] as Triple,
  });
  const grid = {
    scale: [0.001, 0.001, 0.001],
    offset: [0.0005, 0, 0],
  } as const;

  it("keeps the file's grid, offset included, where 21 bits are enough for it", () => {
    const near = frameOf(box(1000, 2000), box(0, 1e6), grid);
    expect(near.step).toEqual([0.001, 0.001, 0.001]);
    expect(near.start[0]).toBeCloseTo(-0.0005, 9);
  });

  it("takes the finest grid that 21 bits can have across the bounds where the file's is too fine", () => {
    const far = frameOf(box(0, 1e6), box(250_000, 500_000), grid);
    expect(far.step[0]).toBeCloseTo(500_000 / (2 ** 21 - 1), 9);
    expect(far.start[0]).toBe(250_000);
  });

  it("keeps the file's grid for the heights of flat and wide bounds", () => {
    const flat = frameOf(
      box(0, 1e6),
      { min: [0, 0, 10], max: [1e6, 1e6, 400] },
      grid,
    );
    expect(flat.step).toEqual([
      1e6 / (2 ** 21 - 1),
      1e6 / (2 ** 21 - 1),
      0.001,
    ]);
  });
});
