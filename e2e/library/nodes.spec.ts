import { expect, test } from "./harness.js";

/** What a node holds, beyond each point being somewhere in the octree. */
for (const [shape, size] of [
  ["a volume", [40, 40, 40]],
  ["flat ground", [400, 400, 0.5]],
] as const) {
  test(`${shape}: the points of a node keep its spacing, and leave no gap`, async ({
    lab,
  }) => {
    const result = await lab.evaluate(async (box) => {
      const { id } = await harness.convert(
        new File(
          [harness.makeLas({ points: 250_000, size: box })],
          "cloud.las",
        ),
      );
      return harness.octreeSpacing(id);
    }, size);
    expect(result).toMatchObject({ close: 0, uncovered: 0 });
    expect(result.inner).toBeGreaterThan(1);
  });
}

test("extra attributes that are vectors, of 3, 6, 12 and 16 bytes, keep every value", async ({
  lab,
}) => {
  const result = await lab.evaluate(async () => {
    const valuesOf = (i: number) => [
      i,
      (i * 7) % 65_536,
      (i * 13) % 65_536,
      i % 251,
      (i * 3) % 251,
      (i * 5) % 251,
      i / 2,
      -i,
      i * 3,
      i + 0.25,
      -i * 1e6,
    ];
    const las = harness.withExtraBytes(harness.makeLas({ points: 30_000 }), {
      bytes: 6 + 3 + 12 + 16,
      described: [
        { name: "Shorts", type: 23 },
        { name: "Bytes", type: 21 },
        { name: "Floats", type: 29 },
        { name: "Doubles", type: 20 },
      ],
      write: (view, at, i) =>
        valuesOf(i).forEach((value, field) => {
          if (field < 3) view.setUint16(at + 2 * field, value, true);
          else if (field < 6) view.setUint8(at + 3 + field, value);
          else if (field < 9)
            view.setFloat32(at + 9 + 4 * (field - 6), value, true);
          else view.setFloat64(at + 21 + 8 * (field - 9), value, true);
        }),
    });
    const { id } = await harness.convert(new File([las], "vectors.las"));
    const rows = await harness.octreeValues(id, [
      "Shorts",
      "Bytes",
      "Floats",
      "Doubles",
    ]);
    return {
      points: new Set(rows.map(([number]) => number)).size,
      wrong: rows.filter((row) => row.join() !== valuesOf(row[0]!).join())
        .length,
    };
  });
  expect(result).toEqual({ points: 30_000, wrong: 0 });
});
