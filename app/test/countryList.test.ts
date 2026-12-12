import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { countryOf, listOf } from "../src/country/countryList.js";

const read = (country: string) =>
  readFileSync(new URL(`../public/countries/${country}.bin`, import.meta.url));

describe("a country's list", () => {
  it.each(["netherlands", "denmark", "switzerland"])(
    "of %s is gzipped, and reads as the same list as its bytes inflated",
    async (name) => {
      const gzipped = read(name);
      expect([gzipped[0], gzipped[1]]).toEqual([0x1f, 0x8b]);
      const raw = gunzipSync(gzipped);
      const [a, b] = [
        countryOf(await listOf(new Response(gzipped))),
        countryOf(await listOf(new Response(raw))),
      ];
      expect(a.overview).toEqual(b.overview);
      expect([a.name, a.corner, a.side, a.filesFrom, a.top]).toEqual([
        b.name,
        b.corner,
        b.side,
        b.filesFrom,
        b.top,
      ]);
      expect(a.files.count).toBe(b.files.count);
      for (let file = 0; file < a.files.count; file++)
        expect(a.files.copcFile(file)).toEqual(b.files.copcFile(file));
    },
    // Denmark's 49,910 files take seconds on a busy or small machine.
    30_000,
  );
});

/** The bytes of a list: a header in JSON, and a column of the differences from the file before for each name of the header. */
function listBytes(
  header: Record<string, unknown>,
  columns: Record<string, number[]>,
): ArrayBuffer {
  const names = Object.keys(columns);
  const files = columns[names[0]!]!.length;
  // Its length is a multiple of four, as in the lists that scripts/country/country.py writes.
  const json = JSON.stringify({ ...header, files, columns: names });
  const text = new TextEncoder().encode(
    json.padEnd(Math.ceil(json.length / 4) * 4, " "),
  );
  const bytes = new Uint8Array(4 + text.length + names.length * files * 4);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, text.length, true);
  bytes.set(text, 4);
  names.forEach((name, i) =>
    columns[name]!.forEach((value, file) =>
      view.setInt32(4 + text.length + (i * files + file) * 4, value, true),
    ),
  );
  return bytes.buffer;
}

const OVERVIEW = {
  file: "overview.copc.laz",
  points: 5,
  format: 6,
  recordBytes: 30,
  scale: [0.01, 0.01, 0.001],
  offset: [1, 2, 3],
  min: [0, 0, 0],
  max: [10, 10, 10],
  centre: [500, 600, 700],
  half: 250,
  index: [10, 20],
};
const HEADER = {
  name: "somewhere",
  corner: [100, 200, 300],
  side: 1000,
  filesFrom: 2,
  top: 50,
  folders: ["https://a.test/", "https://b.test/"],
  names: ["one.copc.laz", "two.copc.laz"],
  overview: OVERVIEW,
};
/** The columns that a table needs, each of them the differences from the file before: 0, but for those that are given. */
const columnsOf = (files: number, given: Record<string, number[]> = {}) =>
  Object.fromEntries(
    [
      "points",
      "pointsGiga",
      "minX",
      "minY",
      "minZ",
      "maxX",
      "maxY",
      "maxZ",
      "side",
      "format",
      "recordBytes",
      "indexAt",
      "indexAtGB",
      "indexSize",
      "unitsX",
      "unitsY",
      "unitsZ",
      "offsetX",
      "offsetY",
      "offsetZ",
    ].map((name) => [name, given[name] ?? new Array<number>(files).fill(0)]),
  );
const COLUMNS = columnsOf(2, { points: [3, 4] });

describe("a list's bytes", () => {
  it("are taken as they are when the first byte is that of gzip and the second is not", async () => {
    const bytes = new Uint8Array([0x1f, 0, 1, 2]);
    expect([...new Uint8Array(await listOf(new Response(bytes)))]).toEqual([
      0x1f, 0, 1, 2,
    ]);
  });

  it("are taken as they are when the second byte is that of gzip and the first is not", async () => {
    const bytes = new Uint8Array([0, 0x8b, 1, 2]);
    expect([...new Uint8Array(await listOf(new Response(bytes)))]).toEqual([
      0, 0x8b, 1, 2,
    ]);
  });

  it("are taken as they are when there is only one byte", async () => {
    expect([
      ...new Uint8Array(await listOf(new Response(new Uint8Array([7])))),
    ]).toEqual([7]);
  });
});

describe("a country's overview", () => {
  it("is a file whose addresses, grid and cube come from the header", () => {
    expect(countryOf(listBytes(HEADER, COLUMNS)).overview).toEqual({
      addresses: [
        "https://a.test/overview.copc.laz",
        "https://b.test/overview.copc.laz",
      ],
      points: 5,
      format: 6,
      recordBytes: 30,
      grid: { units: [100, 100, 1000], offset: [1, 2, 3] },
      min: [0, 0, 0],
      max: [10, 10, 10],
      corner: [250, 350, 450],
      side: 500,
      index: { offset: 10, size: 20 },
    });
  });

  it("is refused when its coordinates are not in a whole part of a metre", () => {
    const header = {
      ...HEADER,
      overview: { ...OVERVIEW, scale: [0.01, 0.01, 0.3] },
    };
    expect(() => countryOf(listBytes(header, COLUMNS))).toThrow(
      "not in a whole part of a metre",
    );
  });
});

describe("the columns of a list", () => {
  it("add each difference to the value of the file before", () => {
    const { files } = countryOf(
      listBytes(HEADER, columnsOf(3, { points: [3, 4, -2] })),
    );
    expect(files.count).toBe(3);
    expect([0, 1, 2].map((file) => files.pointsOf(file))).toEqual([3, 7, 5]);
  });
});

describe("the names of a list's files", () => {
  const nameColumns = Object.fromEntries(
    Array.from({ length: 11 }, (_, i) => [`name${i}`, [i, i * 2]]),
  );
  const addressesOf = (names: string | string[]) =>
    countryOf(
      listBytes(
        { ...HEADER, names, folders: ["https://a.test/"] },
        { ...COLUMNS, ...nameColumns },
      ),
    ).files.copcFile(1).addresses;

  it("are those of the header when it has one for each file", () => {
    expect(addressesOf(["one.copc.laz", "two.copc.laz"])).toEqual([
      "https://a.test/two.copc.laz",
    ]);
  });

  it("are made from the columns when the header has a model, each number in braces being the column of that number", () => {
    expect(addressesOf("{0}/{1}-{10}.laz")).toEqual([
      "https://a.test/0/3-30.laz",
    ]);
  });
});
