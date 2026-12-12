import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readLasHeader, type LasHeader } from "../src/las/lasHeader.js";
import { checkLazRecords } from "../src/las/lazRecords.js";
import { UnsupportedFileError } from "../src/errors.js";

const fixture = (format: number) =>
  readFileSync(
    new URL(`../../../e2e/fixtures/format${format}.laz`, import.meta.url),
  );
const RECORD_ID = 22204;

/** The fixture with some bytes changed. `laszip` is where the data of its LASzip record starts. */
function edited(
  format: number,
  edit: (view: DataView, laszip: number) => void,
): Blob {
  const bytes = new Uint8Array(fixture(format));
  const view = new DataView(bytes.buffer);
  const end = view.getUint32(96, true);
  let record = view.getUint16(94, true);
  while (record < end && view.getUint16(record + 18, true) !== RECORD_ID)
    record += 54 + view.getUint16(record + 20, true);
  edit(view, record + 54);
  return new Blob([bytes]);
}

describe("readLasHeader with LAZ files", () => {
  it.each([0, 1, 2, 3, 6, 7, 8])("accepts format %i", async (format) => {
    expect(
      await readLasHeader(new Blob([new Uint8Array(fixture(format))])),
    ).toMatchObject({ points: 3000, compressed: true });
  });

  it.each([6, 7, 8])(
    "accepts format %i in LASzip's compatibility mode",
    async (format) => {
      const file = readFileSync(
        new URL(
          `../../../e2e/fixtures/format${format}.compatible.laz`,
          import.meta.url,
        ),
      );
      expect(
        await readLasHeader(new Blob([new Uint8Array(file)])),
      ).toMatchObject({ points: 3000, pointFormat: format === 6 ? 1 : 3 });
    },
  );

  const refused: [
    string,
    number,
    (view: DataView, laszip: number) => void,
    RegExp,
  ][] = [
    [
      "no LASzip record",
      3,
      (view, laszip) => view.setUint16(laszip - 36, 1, true),
      /how its points are compressed/,
    ],
    [
      "the wrong compressor",
      7,
      (view, laszip) => view.setUint16(laszip, 2, true),
      /does not match point format 7/,
    ],
    [
      "more items than the format has",
      7,
      (view, laszip) => view.setUint16(laszip + 32, 9, true),
      /do not match point format 7/,
    ],
    [
      "another kind of item",
      3,
      (view, laszip) => view.setUint16(laszip + 34, 10, true),
      /do not match point format 3/,
    ],
    [
      "an item of another size",
      3,
      (view, laszip) => view.setUint16(laszip + 36, 500, true),
      /do not match point format 3/,
    ],
    [
      "an unknown version of an item",
      7,
      (view, laszip) => view.setUint16(laszip + 38, 1, true),
      /do not match point format 7/,
    ],
    [
      "another point format than the compressed one",
      3,
      (view) => view.setUint8(104, 0x81),
      /do not match point format 1/,
    ],
    [
      "more points than the file can hold",
      7,
      (view) => view.setBigUint64(247, 2n ** 62n, true),
      /more than it can hold/,
    ],
    [
      "chunks without points",
      3,
      (view, laszip) => view.setUint32(laszip + 12, 0, true),
      /more than it can hold/,
    ],
  ];
  it.each(refused)("refuses %s", async (_name, format, edit, message) => {
    const reading = readLasHeader(edited(format, edit));
    await expect(reading).rejects.toThrow(UnsupportedFileError);
    await expect(reading).rejects.toThrow(message);
    await expect(reading).rejects.toMatchObject({ code: "damaged-file" });
  });

  const variableChunks = (view: DataView, laszip: number) =>
    view.setUint32(laszip + 12, 0xffffffff, true);

  it("accepts chunks of varying size", async () => {
    expect(await readLasHeader(edited(7, variableChunks))).toMatchObject({
      points: 3000,
    });
  });

  it("still limits the points of chunks of varying size", async () => {
    const endless = edited(7, (view, laszip) => {
      variableChunks(view, laszip);
      view.setBigUint64(247, 2n ** 62n, true);
    });
    await expect(readLasHeader(endless)).rejects.toThrow(
      /more than it can hold/,
    );
  });
});

type Item = readonly [type: number, size: number, version: number];

/** One variable length record of LASzip, with `dataBytes` bytes of data written and `announced` in its header. */
function laszipRecord({
  compressor = 2,
  chunkSize = 100,
  items,
  dataBytes = 34 + items.length * 6,
  announced = dataBytes,
}: {
  compressor?: number;
  chunkSize?: number;
  items: readonly Item[];
  dataBytes?: number;
  announced?: number;
}): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(54 + dataBytes));
  new TextEncoder()
    .encode("laszip encoded")
    .forEach((byte, i) => view.setUint8(2 + i, byte));
  view.setUint16(18, RECORD_ID, true);
  view.setUint16(20, announced, true);
  const data = 54;
  view.setUint16(data, compressor, true);
  view.setUint32(data + 12, chunkSize, true);
  if (dataBytes >= 34) view.setUint16(data + 32, items.length, true);
  items.forEach(([type, size, version], i) => {
    const at = data + 34 + i * 6;
    if (at + 6 > view.byteLength) return;
    view.setUint16(at, type, true);
    view.setUint16(at + 2, size, true);
    view.setUint16(at + 4, version, true);
  });
  return view.buffer;
}

/** A compressed file of 1000 bytes whose points start at byte 300. */
const lazHeader = (pointFormat: number, recordLength: number, points = 10) =>
  ({
    version: "1.2",
    pointFormat,
    recordLength,
    points,
    headerSize: 227,
    pointDataOffset: 300,
    compressed: true,
  }) satisfies LasHeader;
const FILE_BYTES = 1000;
const POINT_BYTES = FILE_BYTES - 300;

describe("checkLazRecords", () => {
  const check = (records: ArrayBuffer, header: LasHeader) => () =>
    checkLazRecords(records, header, FILE_BYTES);
  const format3: Item[] = [
    [6, 20, 2],
    [7, 8, 2],
    [8, 6, 2],
  ];

  it("accepts format 4 with its point, time and wave packet items", () => {
    const items: Item[] = [
      [6, 20, 2],
      [7, 8, 2],
      [9, 29, 2],
    ];
    expect(check(laszipRecord({ items }), lazHeader(4, 57))).not.toThrow();
  });

  it("accepts format 5 with its point, time, colour and wave packet items", () => {
    const items: Item[] = [...format3, [9, 29, 2]];
    expect(check(laszipRecord({ items }), lazHeader(5, 63))).not.toThrow();
  });

  it("accepts format 3 compressed point by point, without chunks", () => {
    const record = laszipRecord({
      compressor: 1,
      chunkSize: 0,
      items: format3,
    });
    expect(check(record, lazHeader(3, 34))).not.toThrow();
  });

  it("refuses format 3 compressed in layers, as only formats 6 to 10 are", () => {
    const record = laszipRecord({ compressor: 3, items: format3 });
    expect(check(record, lazHeader(3, 34))).toThrow(
      "This LAZ file is damaged: its compression does not match point format 3.",
    );
  });

  it("accepts version 1 of the items of format 0", () => {
    const record = laszipRecord({ items: [[6, 20, 1]] });
    expect(check(record, lazHeader(0, 20))).not.toThrow();
  });

  it("refuses version 3 of the items of format 0, which is a layered one", () => {
    const record = laszipRecord({ items: [[6, 20, 3]] });
    expect(check(record, lazHeader(0, 20))).toThrow(
      "This LAZ file is damaged: its compressed points do not match point format 0.",
    );
  });

  it("accepts version 3 of the items of format 6", () => {
    const record = laszipRecord({ compressor: 3, items: [[10, 30, 3]] });
    expect(check(record, lazHeader(6, 30))).not.toThrow();
  });

  it("accepts version 4 of the items of format 6", () => {
    const record = laszipRecord({ compressor: 3, items: [[10, 30, 4]] });
    expect(check(record, lazHeader(6, 30))).not.toThrow();
  });

  it("refuses a LASzip record too short to count its items", () => {
    const record = laszipRecord({ items: [[6, 20, 2]], dataBytes: 20 });
    expect(check(record, lazHeader(0, 20))).toThrow(
      expect.objectContaining({
        code: "damaged-file",
        message:
          "This LAZ file is damaged: it does not say how its points are compressed.",
      }),
    );
  });

  it("refuses a LASzip record that ends inside its items", () => {
    const record = laszipRecord({ items: format3, dataBytes: 40 });
    expect(check(record, lazHeader(3, 34))).toThrow(
      expect.objectContaining({
        code: "damaged-file",
        message:
          "This LAZ file is damaged: its compressed points do not match point format 3.",
      }),
    );
  });

  it("refuses a LASzip record that announces more bytes than the records have", () => {
    const record = laszipRecord({ items: format3, announced: 500 });
    expect(check(record, lazHeader(3, 34))).toThrow(
      expect.objectContaining({
        code: "damaged-file",
        message:
          "This LAZ file is damaged: it does not say how its points are compressed.",
      }),
    );
  });

  // 700 bytes of points of 20 bytes start at most 35 chunks of 100 points.
  it("accepts as many points as its chunks can start", () => {
    const record = laszipRecord({ chunkSize: 100, items: [[6, 20, 2]] });
    expect(check(record, lazHeader(0, 20, 3500))).not.toThrow();
  });

  it("refuses one point more than its chunks can start", () => {
    const record = laszipRecord({ chunkSize: 100, items: [[6, 20, 2]] });
    expect(check(record, lazHeader(0, 20, 3501))).toThrow(
      "This LAZ file is damaged: its header announces 3,501 points, more than it can hold.",
    );
  });

  it("accepts as many points as chunks of varying size can hold", () => {
    const record = laszipRecord({ chunkSize: 0xffffffff, items: [[6, 20, 2]] });
    const most = POINT_BYTES * 2 ** 18;
    expect(check(record, lazHeader(0, 20, most))).not.toThrow();
  });

  it("refuses one point more than chunks of varying size can hold", () => {
    const record = laszipRecord({ chunkSize: 0xffffffff, items: [[6, 20, 2]] });
    const most = POINT_BYTES * 2 ** 18;
    expect(check(record, lazHeader(0, 20, most + 1))).toThrow(
      "This LAZ file is damaged: its header announces 183,500,801 points, more than it can hold.",
    );
  });
});
