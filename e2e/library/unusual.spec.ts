import { expect, test } from "./harness.js";

/** Files that are valid but rare, and files whose descriptions are wrong. Each of these once gave a wrong octree or a crash. */
const UINT8 = 1;
const UINT16 = 3;
const FLOAT = 9;

test("thousands of copies of a point: every distinct point is kept", async ({
  lab,
}) => {
  const positions = await lab.evaluate(async () => {
    const copies = (count: number, point: readonly number[]) =>
      Array.from({ length: count }, () => point);
    const others = Array.from({ length: 2000 }, (_, i) => [
      ((i * 7919) % 10_000) / 1000,
      ((i * 104_729) % 10_000) / 1000,
      ((i * 1_299_709) % 10_000) / 1000,
      0,
      0,
      255,
    ]);
    const las = harness.lasFromPoints([
      [0, 0, 0, 1, 1, 1],
      [10, 10, 10, 1, 1, 1],
      ...copies(12_000, [5, 5, 5, 255, 0, 0]),
      ...copies(500, [5, 5, 5.001, 0, 255, 0]),
      ...others,
    ]);
    const { octreeRows } = await import("/e2e/harness/octree.js" as string);
    const { lasGrid, lasRows } = await import("/e2e/harness/las.js" as string);
    const { id } = await harness.convert(new File([las], "copies.las"));
    const distinct = (rows: string[]) => [...new Set(rows)].sort().join("\n");
    const [expected, actual] = [
      distinct(lasRows(las)),
      distinct(await octreeRows(id, lasGrid(las))),
    ];
    return { same: expected === actual, count: expected.split("\n").length };
  });
  // The two corners, the two places with copies, and the others: every position once.
  expect(positions).toEqual({ same: true, count: 2 + 2 + 2000 });
});

test("points that share a position and differ in the rest are all kept", async ({
  lab,
}) => {
  // 400,000 points on 125,000 positions, in a box so large that they all fall in one cell of the grid.
  const result = await lab.evaluate(async () => {
    const las = harness.makeLas({
      points: 400_000,
      size: [0.049, 0.049, 0.049],
    });
    const view = new DataView(las);
    const HEADER_MAX_X = 179;
    for (const axis of [0, 1, 2])
      view.setFloat64(
        HEADER_MAX_X + 16 * axis,
        view.getFloat64(HEADER_MAX_X + 16 * axis, true) + 50_000,
        true,
      );
    return harness.convertAndCompare(new File([las], "shared.las"), las);
  });
  expect(result).toMatchObject({
    points: 400_000,
    identical: true,
    firstDifference: null,
  });
});

for (const points of [1, 3000]) {
  test(`a box much larger than its cloud, ${points.toLocaleString("en-US")} points, keeps every point`, async ({
    lab,
  }) => {
    const result = await lab.evaluate((count) => {
      const las = harness.makeLas({ points: count });
      const view = new DataView(las);
      const HEADER_MAX_X = 179;
      const HEADER_MIN_X = 187;
      for (const axis of [0, 1, 2]) {
        view.setFloat64(
          HEADER_MAX_X + 16 * axis,
          view.getFloat64(HEADER_MAX_X + 16 * axis, true) + 50_000,
          true,
        );
        view.setFloat64(
          HEADER_MIN_X + 16 * axis,
          view.getFloat64(HEADER_MIN_X + 16 * axis, true) - 100,
          true,
        );
      }
      return harness.convertAndCompare(new File([las], "box.las"), las);
    }, points);
    expect(result).toMatchObject({
      points,
      identical: true,
      firstDifference: null,
    });
  });
}

type Extra = { name: string; type: number; options?: number };

/**
 * Converts 3,000 points with a uint16 (the point's number) and a float (half of it, or NaN with `nanFloats`) after
 * `padding` bytes. Returns the octree's extra attributes and the sum of each.
 */
async function convertExtras(
  lab: import("@playwright/test").Page,
  described: readonly Extra[],
  { padding = 0, nanFloats = false } = {},
) {
  return lab.evaluate(
    async ([extras, skipped, nan]) => {
      const las = harness.withExtraBytes(harness.makeLas({ points: 3000 }), {
        bytes: skipped + 6,
        described: extras,
        write: (view, at, i) => {
          view.setUint16(at + skipped, i, true);
          view.setFloat32(at + skipped + 2, nan ? NaN : i / 2, true);
        },
      });
      const result = await harness.convert(new File([las], "extras.las"));
      if (result.error) return { error: result.error, names: [], sums: [] };
      const metadata = JSON.parse(
        await (
          await harness.library.openOctreeFile(result.id, "metadata.json")
        ).text(),
      ) as {
        attributes: { name: string }[];
      };
      const names = metadata.attributes
        .slice(metadata.attributes.findIndex(({ name }) => name === "rgb") + 1)
        .map(({ name }) => name);
      return {
        error: "",
        names,
        sums: await harness.octreeSums(result.id, names),
      };
    },
    [described, padding, nanFloats] as const,
  );
}

const NUMBERS = (3000 * 2999) / 2;

test("extra bytes without a meaning are skipped", async ({ lab }) => {
  const result = await convertExtras(
    lab,
    [
      { name: "padding", type: 0, options: 5 },
      { name: "Number", type: UINT16 },
      { name: "Half", type: FLOAT },
    ],
    { padding: 5 },
  );
  expect(result).toEqual({
    error: "",
    names: ["Number", "Half"],
    sums: [NUMBERS, NUMBERS / 2],
  });
});

test("extra bytes named like a LAS attribute, or like each other, get (extra) after their names", async ({
  lab,
}) => {
  const result = await convertExtras(lab, [
    { name: "intensity", type: UINT16 },
    { name: "rgb", type: FLOAT },
  ]);
  expect(result).toEqual({
    error: "",
    names: ["intensity (extra)", "rgb (extra)"],
    sums: [NUMBERS, NUMBERS / 2],
  });
  expect(
    (
      await convertExtras(lab, [
        { name: "A", type: UINT16 },
        { name: "A", type: FLOAT },
      ])
    ).names,
  ).toEqual(["A", "A (extra)"]);
});

test("a description longer than the records keeps only what the records hold", async ({
  lab,
}) => {
  const result = await convertExtras(lab, [
    { name: "Number", type: UINT16 },
    { name: "Half", type: FLOAT },
    { name: "Beyond", type: UINT8 },
    { name: "Further", type: FLOAT },
  ]);
  expect(result).toEqual({
    error: "",
    names: ["Number", "Half"],
    sums: [NUMBERS, NUMBERS / 2],
  });
});

test("an unknown type of extra bytes is left out", async ({ lab }) => {
  expect(
    await convertExtras(lab, [
      { name: "Number", type: UINT16 },
      { name: "New", type: 77 },
    ]),
  ).toEqual({ error: "", names: ["Number"], sums: [NUMBERS] });
});

test("64-bit integers become doubles, which potree-core can read", async ({
  lab,
}) => {
  const result = await lab.evaluate(async () => {
    const las = harness.withExtraBytes(harness.makeLas({ points: 3000 }), {
      bytes: 16,
      described: [
        { name: "Signed", type: 8 },
        { name: "Unsigned", type: 7 },
      ],
      write: (view, at, i) => {
        view.setBigInt64(at, BigInt(-i), true);
        view.setBigUint64(at + 8, 2n ** 40n + BigInt(i), true);
      },
    });
    const { id } = await harness.convert(new File([las], "clusters.las"));
    const metadata = JSON.parse(
      await (await harness.library.openOctreeFile(id, "metadata.json")).text(),
    ) as {
      attributes: {
        name: string;
        type: string;
        min: number[];
        max: number[];
      }[];
    };
    const [signed, unsigned] = await harness.octreeSums(id, [
      "Signed",
      "Unsigned",
    ]);
    const sums = [signed, unsigned! - 3000 * 2 ** 40];
    return {
      sums,
      attributes: metadata.attributes
        .slice(-2)
        .map(({ name, type, min, max }) => ({ name, type, min, max })),
    };
  });
  expect(result).toEqual({
    sums: [-NUMBERS, NUMBERS],
    attributes: [
      { name: "Signed", type: "double", min: [-2999], max: [0] },
      {
        name: "Unsigned",
        type: "double",
        min: [2 ** 40],
        max: [2 ** 40 + 2999],
      },
    ],
  });
});

test("an extra attribute without any valid value is still kept", async ({
  lab,
}) => {
  expect(
    await convertExtras(
      lab,
      [
        { name: "Number", type: UINT16 },
        { name: "Half", type: FLOAT },
      ],
      { nanFloats: true },
    ),
  ).toMatchObject({ error: "", names: ["Number", "Half"] });
});

test("a chunk table with an impossible number of chunks is passed over, and every point read", async ({
  lab,
}) => {
  const results = await lab.evaluate(async () => {
    const source = await (
      await fetch("/e2e/fixtures/format7.laz")
    ).arrayBuffer();
    const convert = (chunks: number) => {
      const laz = source.slice(0);
      const view = new DataView(laz);
      const POINT_DATA_AT = 96;
      const table = Number(
        view.getBigInt64(view.getUint32(POINT_DATA_AT, true), true),
      );
      view.setUint32(table + 4, chunks, true);
      return harness.convert(new File([laz], `${chunks}.laz`));
    };
    return [await convert(0xffffffff), await convert(0x20000000)];
  });
  // The table only speeds up seeking: without it the points are read in order.
  for (const result of results) expect(result).toMatchObject({ points: 3000 });
});

test("a compressed point whose size overflows is refused as damaged", async ({
  lab,
}) => {
  const result = await lab.evaluate(async () => {
    const laz = await (await fetch("/e2e/fixtures/format7.laz")).arrayBuffer();
    const view = new DataView(laz);
    const POINT_DATA_AT = 96;
    const RECORD_LENGTH = 105;
    // After the table's address, the first point and its count come the sizes of the layers.
    const layers =
      view.getUint32(POINT_DATA_AT, true) +
      8 +
      view.getUint16(RECORD_LENGTH, true) +
      4;
    view.setUint32(layers, 0xffffffff, true);
    view.setUint32(layers + 4, 0xffffffff, true);
    return harness.convert(new File([laz], "layers.laz"));
  });
  expect(result).toMatchObject({
    name: "UnsupportedFileError",
    error: expect.stringContaining("damaged or incomplete"),
  });
});
