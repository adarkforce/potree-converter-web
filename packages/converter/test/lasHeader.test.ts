import { describe, expect, it } from "vitest";
import { parseLasHeader, readLasHeader } from "../src/las/lasHeader.js";
import { UnsupportedFileError } from "../src/errors.js";

type Fields = {
  minor?: number;
  format?: number;
  length?: number;
  points?: number;
  extendedPoints?: bigint;
  headerBytes?: number;
  headerSize?: number;
  pointDataOffset?: number;
  records?: number;
  scale?: number;
  offset?: number;
  min?: number;
  max?: number;
};

function header({
  minor = 2,
  format = 3,
  length = 34,
  points = 10,
  extendedPoints,
  headerBytes = 375,
  headerSize = 227,
  pointDataOffset = 227,
  records = 0,
  scale = 0.001,
  offset = 0,
  min = 0,
  max = 10,
}: Fields = {}): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(headerBytes));
  view.setUint32(0, 0x4c415346);
  view.setUint8(24, 1);
  view.setUint8(25, minor);
  view.setUint16(94, headerSize, true);
  view.setUint32(96, pointDataOffset, true);
  view.setUint32(100, records, true);
  view.setUint8(104, format);
  view.setUint16(105, length, true);
  view.setUint32(107, points, true);
  for (const axis of [0, 1, 2]) {
    view.setFloat64(131 + axis * 8, scale, true);
    view.setFloat64(155 + axis * 8, offset, true);
    view.setFloat64(179 + axis * 16, max, true);
    view.setFloat64(187 + axis * 16, min, true);
  }
  if (extendedPoints !== undefined)
    view.setBigUint64(247, extendedPoints, true);
  return view.buffer;
}

describe("parseLasHeader", () => {
  it("reads an uncompressed header", () => {
    expect(parseLasHeader(header(), 227 + 340)).toEqual({
      version: "1.2",
      pointFormat: 3,
      recordLength: 34,
      points: 10,
      headerSize: 227,
      pointDataOffset: 227,
      compressed: false,
    });
  });

  it.each([
    ["the high bit", 0x80],
    ["the bit below it", 0x40],
    ["both bits", 0xc0],
  ])(
    "recognises LAZ by %s that LASzip sets over the point format",
    (_name, bits) => {
      expect(parseLasHeader(header({ format: 3 | bits }), 300)).toMatchObject({
        pointFormat: 3,
        compressed: true,
      });
    },
  );

  it("takes the 64-bit count of LAS 1.4", () => {
    const large = header({
      minor: 4,
      format: 0x86,
      points: 0,
      extendedPoints: 5_000_000_000n,
    });
    expect(parseLasHeader(large, 1e9).points).toBe(5_000_000_000);
  });

  it("takes the 32-bit count of LAS 1.4 when the 64-bit one is empty", () => {
    const small = header({
      minor: 4,
      format: 0x86,
      points: 7,
      extendedPoints: 0n,
    });
    expect(parseLasHeader(small, 1e9).points).toBe(7);
  });

  it("does not read the 64-bit count of older versions, where other bytes are there", () => {
    expect(parseLasHeader(header({ extendedPoints: 99n }), 1e6).points).toBe(
      10,
    );
  });

  it.each([
    ["an empty file", new ArrayBuffer(0), /not a LAS or LAZ file/, "not-las"],
    [
      "another format",
      new TextEncoder().encode("ply\n".repeat(100)).buffer as ArrayBuffer,
      /not a LAS or LAZ file/,
      "not-las",
    ],
    [
      "a later version",
      header({ minor: 5 }),
      /LAS 1\.5 is not supported/,
      "las-version",
    ],
    [
      "waveform formats",
      header({ minor: 4, format: 9 }),
      /format 9 is not supported/,
      "point-format",
    ],
    ["no points", header({ points: 0 }), /has no points/, "no-points"],
    [
      "points inside the header",
      header({ pointDataOffset: 100 }),
      /where the points are/,
      "damaged-file",
    ],
    [
      "a header shorter than any",
      header({ headerSize: 100 }),
      /where the points are/,
      "damaged-file",
    ],
    [
      "a file that ends before its points",
      header({ pointDataOffset: 2e6 }),
      /ends before its points/,
      "incomplete-file",
    ],
    [
      "more records than there is room for",
      header({ records: 0x04000000 }),
      /more records/,
      "damaged-file",
    ],
    [
      "points too short for their format",
      header({ length: 20 }),
      /too short for format 3/,
      "damaged-file",
    ],
    [
      "a scale of zero",
      header({ scale: 0 }),
      /scale or the offset/,
      "damaged-file",
    ],
    [
      "a negative scale",
      header({ scale: -0.01 }),
      /negative coordinate scale/,
      "damaged-file",
    ],
    [
      "an infinite scale",
      header({ scale: Infinity }),
      /scale or the offset/,
      "damaged-file",
    ],
    [
      "an offset that is not a number",
      header({ offset: NaN }),
      /scale or the offset/,
      "damaged-file",
    ],
    [
      "an inverted box",
      header({ min: 10, max: 0 }),
      /bounding box/,
      "damaged-file",
    ],
    [
      "a box larger than its coordinates can reach",
      header({ max: 4.3e6 }),
      /bounding box/,
      "damaged-file",
    ],
    [
      "an infinite box",
      header({ max: Infinity }),
      /bounding box/,
      "damaged-file",
    ],
    [
      "a box that is not a number",
      header({ min: NaN }),
      /bounding box/,
      "damaged-file",
    ],
  ] as const)("refuses %s", (_name, bytes, message, code) => {
    expect(() => parseLasHeader(bytes, 1e6)).toThrow(UnsupportedFileError);
    expect(() => parseLasHeader(bytes, 1e6)).toThrow(message);
    expect(() => parseLasHeader(bytes, 1e6)).toThrow(
      expect.objectContaining({ code }),
    );
  });

  it("says how many points a file cut short still has", () => {
    expect(() => parseLasHeader(header(), 227 + 34 * 4 + 5)).toThrow(
      expect.objectContaining({
        code: "incomplete-file",
        message:
          "This file is incomplete: its header announces 10 points, but it holds only 4.",
      }),
    );
  });
});

describe("readLasHeader", () => {
  /** A LAS 1.4 file of a terabyte, of which only the header is read. */
  const fileOf = (points: bigint) => {
    const bytes = header({
      minor: 4,
      format: 6,
      length: 30,
      points: 0,
      extendedPoints: points,
    });
    return {
      size: 1e12,
      slice: (from: number, to: number) => new Blob([bytes.slice(from, to)]),
    } as Blob;
  };

  it("refuses more points than LASzip can number", async () => {
    await expect(readLasHeader(fileOf(2n ** 32n))).rejects.toMatchObject({
      code: "too-many-points",
      message:
        "This file has 4,294,967,296 points. Files of up to 4,294,967,295 points are supported.",
    });
  });

  it("accepts as many points as LASzip can number", async () => {
    expect((await readLasHeader(fileOf(2n ** 32n - 1n))).points).toBe(
      4_294_967_295,
    );
  });
});

describe("parseLasHeader at the edges of what it accepts", () => {
  /** The header of `header()` with one more change. */
  const edited = (fields: Fields, edit: (view: DataView) => void) => {
    const bytes = header(fields);
    edit(new DataView(bytes));
    return bytes;
  };
  const uncompressed = (fields: Partial<LasHeaderFields> = {}) => ({
    version: "1.2",
    pointFormat: 3,
    recordLength: 34,
    points: 10,
    headerSize: 227,
    pointDataOffset: 227,
    compressed: false,
    ...fields,
  });
  type LasHeaderFields = ReturnType<typeof parseLasHeader>;

  it("reads a header of exactly 227 bytes, as LAS 1.0 to 1.3 have", () => {
    expect(parseLasHeader(header({ headerBytes: 227 }), 1e6)).toEqual(
      uncompressed(),
    );
  });

  it("refuses LAS 2.2, a major version it does not know", () => {
    const later = edited({}, (view) => view.setUint8(24, 2));
    expect(() => parseLasHeader(later, 1e6)).toThrow(
      expect.objectContaining({
        code: "las-version",
        message: "LAS 2.2 is not supported. Versions 1.0 to 1.4 are.",
      }),
    );
  });

  it("takes the 64-bit count of a LAS 1.4 header that ends right after it", () => {
    const bytes = header({
      minor: 4,
      headerBytes: 255,
      points: 0,
      extendedPoints: 5n,
    });
    expect(parseLasHeader(bytes, 1e6).points).toBe(5);
  });

  it("takes the 32-bit count of a LAS 1.4 header that ends inside the 64-bit one", () => {
    const bytes = header({ minor: 4, headerBytes: 254, points: 7 });
    expect(parseLasHeader(bytes, 1e6).points).toBe(7);
  });

  it("refuses a file that ends where its points would start", () => {
    expect(() => parseLasHeader(header(), 227)).toThrow(
      expect.objectContaining({
        code: "incomplete-file",
        message: "This file is incomplete: it ends before its points.",
      }),
    );
  });

  it("accepts records that fill the room before the points exactly", () => {
    const bytes = header({ records: 5, pointDataOffset: 5 * 54 });
    expect(parseLasHeader(bytes, 1e6)).toEqual(
      uncompressed({ pointDataOffset: 270 }),
    );
  });

  it("refuses one record more than there is room for before the points", () => {
    const bytes = header({ records: 6, pointDataOffset: 5 * 54 });
    expect(() => parseLasHeader(bytes, 1e6)).toThrow(
      "This file is damaged: its header announces more records than it has room for.",
    );
  });

  it("refuses a negative scale on the z axis alone", () => {
    const bytes = edited({}, (view) => view.setFloat64(131 + 16, -0.001, true));
    expect(() => parseLasHeader(bytes, 1e6)).toThrow(
      "This file has a negative coordinate scale, which is not supported.",
    );
  });

  it("refuses an offset that is not a number on the z axis alone", () => {
    const bytes = edited({}, (view) => view.setFloat64(155 + 16, NaN, true));
    expect(() => parseLasHeader(bytes, 1e6)).toThrow(
      "This file is damaged: the scale or the offset of its coordinates is not valid.",
    );
  });

  it("refuses an offset so large that adding the reach of the coordinates overflows", () => {
    const bytes = header({ scale: 1e298, offset: 1.7e308, min: 0, max: 10 });
    expect(() => parseLasHeader(bytes, 1e6)).toThrow(
      "This file is damaged: the scale or the offset of its coordinates is not valid.",
    );
  });

  it("accepts a flat box, as a cloud of one height has", () => {
    expect(parseLasHeader(header({ min: 5, max: 5 }), 1e6)).toEqual(
      uncompressed(),
    );
  });

  it("accepts a box exactly as wide as its coordinates can reach", () => {
    const bytes = header({ scale: 0.001, min: 0, max: 0.001 * 2 ** 32 });
    expect(parseLasHeader(bytes, 1e6)).toEqual(uncompressed());
  });
});
