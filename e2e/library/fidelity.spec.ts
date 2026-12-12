import { expect, test } from "./harness.js";

/** Every attribute of every point must come out of the octree as it went in. */
test.describe("the octree holds exactly the source's points", () => {
  for (const format of [0, 1, 2, 3, 6, 7, 8]) {
    for (const extension of ["las", "laz"]) {
      test(`point format ${format}, ${extension}`, async ({ lab }) => {
        const result = await lab.evaluate(
          async ([name, source]) => {
            const bytes = await (
              await fetch(`/e2e/fixtures/${source}`)
            ).arrayBuffer();
            return harness.convertAndCompare(
              await harness.fetchFile(`/e2e/fixtures/${name}`),
              bytes,
            );
          },
          [`format${format}.${extension}`, `format${format}.las`],
        );
        expect(result).toMatchObject({
          points: 3000,
          sourcePoints: 3000,
          identical: true,
          firstDifference: null,
        });
      });
    }
  }

  for (const format of [6, 7, 8]) {
    test(`point format ${format}, laz in compatibility mode`, async ({
      lab,
    }) => {
      const result = await lab.evaluate(async (name) => {
        const source = await (
          await fetch(`/e2e/fixtures/${name}.las`)
        ).arrayBuffer();
        return harness.convertAndCompare(
          await harness.fetchFile(`/e2e/fixtures/${name}.compatible.laz`),
          source,
        );
      }, `format${format}`);
      expect(result).toMatchObject({
        points: 3000,
        sourcePoints: 3000,
        identical: true,
        firstDifference: null,
      });
    });
  }

  for (const format of [0, 1, 2, 4, 5] as const) {
    test(`point format ${format}, with an extra attribute after its fields`, async ({
      lab,
    }) => {
      // The extra bytes start after the fields of each format: one place later in formats 0 to 5 since
      // they also have classification flags.
      const result = await lab.evaluate(async (given) => {
        const source =
          given <= 2
            ? await (
                await fetch(`/e2e/fixtures/format${given}.las`)
              ).arrayBuffer()
            : harness.withWaveforms(
                harness.makeLas({ points: 3000 }),
                given as 4 | 5,
              );
        const las = harness.withExtraBytes(source, {
          bytes: 4,
          described: [{ name: "Amplitude", type: 9 }],
          write: (view: DataView, at: number, i: number) =>
            view.setFloat32(at, i / 2, true),
        });
        const { id: _, ...compared } = await harness.convertAndCompare(
          new File([las], "extra.las"),
          las,
        );
        return compared;
      }, format);
      expect(result).toMatchObject({
        points: 3000,
        identical: true,
        firstDifference: null,
      });
    });
  }

  for (const format of [4, 5] as const) {
    test(`point format ${format}, without its waveforms`, async ({ lab }) => {
      const result = await lab.evaluate(async (given) => {
        const las = harness.withWaveforms(
          harness.makeLas({ points: 3000 }),
          given,
        );
        const { id, ...compared } = await harness.convertAndCompare(
          new File([las], "flight.las"),
          las,
        );
        const metadata = await (
          await harness.library.openOctreeFile(id, "metadata.json")
        ).text();
        return { ...compared, waveforms: metadata.includes("wave") };
      }, format);
      expect(result).toMatchObject({
        points: 3000,
        identical: true,
        firstDifference: null,
        waveforms: false,
      });
    });
  }

  // 10,000 points is where the converter starts to split a node.
  for (const points of [2, 9_999, 10_000, 10_001, 300_000]) {
    test(`${points.toLocaleString("en-US")} points`, async ({ lab }) => {
      const result = await lab.evaluate((count) => {
        const las = harness.makeLas({ points: count, seed: count });
        return harness.convertAndCompare(new File([las], "cloud.las"), las);
      }, points);
      expect(result).toMatchObject({
        points,
        identical: true,
        firstDifference: null,
      });
    });
  }

  for (const corner of [9_999, 10_000, 10_001]) {
    test(`a node of ${corner.toLocaleString("en-US")} points`, async ({
      lab,
    }) => {
      const result = await lab.evaluate((count) => {
        const las = harness.makeLas({
          points: count + 5_000,
          corner: count,
          size: [80, 80, 80],
        });
        return harness.convertAndCompare(new File([las], "cloud.las"), las);
      }, corner);
      expect(result).toMatchObject({
        points: corner + 5_000,
        identical: true,
        firstDifference: null,
      });
    });
  }

  test("a flat cloud", async ({ lab }) => {
    const result = await lab.evaluate(() => {
      const las = harness.makeLas({ points: 20_000, size: [100, 100, 0] });
      return harness.convertAndCompare(new File([las], "flat.las"), las);
    });
    expect(result).toMatchObject({ identical: true });
  });

  test("a header whose box is rounded by half a step keeps every point as it is", async ({
    lab,
  }) => {
    const result = await lab.evaluate(() => {
      const las = harness.makeLas({ points: 20_000, box: 0.0005 });
      return harness.convertAndCompare(new File([las], "rounded.las"), las);
    });
    expect(result).toMatchObject({ points: 20_000, identical: true });
  });

  test("a box that is not on the grid of the coordinates", async ({ lab }) => {
    const result = await lab.evaluate(async () => {
      const las = harness.makeLas({ points: 20_000 });
      const view = new DataView(las);
      const HEADER_MIN_X_Y_Z = [187, 203, 219];
      for (const at of HEADER_MIN_X_Y_Z)
        view.setFloat64(at, view.getFloat64(at, true) - 0.0004, true);
      const compared = await harness.convertAndCompare(
        new File([las], "off.las"),
        las,
      );
      const metadata = JSON.parse(
        await (
          await harness.library.openOctreeFile(compared.id, "metadata.json")
        ).text(),
      ) as {
        offset: number[];
      };
      return {
        ...compared,
        steps: [500000, 4500000, 100].map(
          (origin, axis) => (metadata.offset[axis]! - origin) / 0.001,
        ),
      };
    });
    expect(result).toMatchObject({ identical: true });
    for (const steps of result.steps)
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(0.001);
  });

  for (const encoding of ["meshopt", "none"] as const) {
    for (const options of [{ encoding }, { encoding, outOfCore: true }]) {
      test(`with ${JSON.stringify(options)}`, async ({ lab }) => {
        const result = await lab.evaluate(async (given) => {
          const las = harness.makeLas({ points: 300_000 });
          const compared = await harness.convertAndCompare(
            new File([las], "cloud.las"),
            las,
            given,
          );
          return {
            ...compared,
            encoding: JSON.parse(
              await (
                await harness.library.openOctreeFile(
                  compared.id,
                  "metadata.json",
                )
              ).text(),
            ).encoding as string,
          };
        }, options);
        expect(result).toMatchObject({
          points: 300_000,
          identical: true,
          firstDifference: null,
          encoding: encoding === "none" ? "DEFAULT" : "MESHOPT",
        });
      });
    }
    test(`all attributes of format 7, with ${encoding}`, async ({ lab }) => {
      const result = await lab.evaluate(async (given) => {
        const source = await (
          await fetch("/e2e/fixtures/format7.las")
        ).arrayBuffer();
        return harness.convertAndCompare(
          await harness.fetchFile("/e2e/fixtures/format7.laz"),
          source,
          { encoding: given },
        );
      }, encoding);
      expect(result).toMatchObject({
        points: 3000,
        identical: true,
        firstDifference: null,
      });
    });
  }

  for (const encoding of ["brotli", "meshopt"] as const) {
    test(`coordinates on a coarser grid, with ${encoding}`, async ({ lab }) => {
      const result = await lab.evaluate(async (given) => {
        const las = harness.makeLas({ points: 100_000 });
        const converted = await harness.convert(new File([las], "cloud.las"), {
          encoding: given,
          coordinateStep: 0.05,
        });
        const finer = await harness.convert(new File([las], "cloud.las"), {
          encoding: given,
        });
        return { converted, finer };
      }, encoding);
      const size = (octree: {
        readonly files: readonly {
          readonly path: string;
          readonly size: number;
        }[];
      }) => octree.files.find(({ path }) => path === "octree.bin")!.size;
      expect(result.converted).toMatchObject({
        points: 100_000,
        cached: false,
      });
      expect(result.finer).toMatchObject({ points: 100_000, cached: false });
      expect(size(result.converted)).toBeLessThan(size(result.finer) * 0.95);
    });
  }

  test("each point moves to the next place on the grid, and no further", async ({
    lab,
  }) => {
    // No place of the file is in the middle between two of this grid.
    const result = await lab.evaluate(async () => {
      const las = harness.makeLas({ points: 50_000 });
      const { id } = await harness.convert(new File([las], "cloud.las"), {
        coordinateStep: 0.049,
      });
      const { scale, offset } = JSON.parse(
        await (
          await harness.library.openOctreeFile(id, "metadata.json")
        ).text(),
      ) as {
        scale: number[];
        offset: number[];
      };
      const onGrid = (value: number, axis: number) =>
        Math.round((value - offset[axis]!) / 0.049);
      const expected = harness
        .lasRows(las)
        .map((row: string) =>
          row
            .split(",")
            .slice(0, 3)
            .map((steps, axis) =>
              onGrid(
                Number(steps) * 0.001 + [500000, 4500000, 100][axis]!,
                axis,
              ),
            )
            .join(),
        )
        .sort();
      const actual = (await harness.octreeValues(id, ["position"]))
        .map((place: number[]) => place.join())
        .sort();
      return {
        scale,
        points: actual.length,
        others: expected.filter((row: string, i: number) => row !== actual[i])
          .length,
      };
    });
    expect(result).toEqual({
      scale: [0.049, 0.049, 0.049],
      points: 50_000,
      others: 0,
    });
  });

  for (const [side, low, high, corner] of [
    ["upper", 10.4, 10.6, 0],
    ["lower", 0.3, 1, 10],
  ] as const) {
    test(`thousands of points at two places of a coarse grid, at the ${side} side of the cloud, are all kept`, async ({
      lab,
    }) => {
      const result = await lab.evaluate(
        async (places) => {
          const at = (x: number, count: number) =>
            Array.from({ length: count }, () => [x, 5, 5, 1, 2, 3]);
          const las = harness.lasFromPoints(
            [
              [places.corner, places.corner, places.corner, 1, 2, 3],
              ...at(places.low, 6000),
              ...at(places.high, 6000),
            ],
            [0, 0, 0],
          );
          const { id, points } = await harness.convert(
            new File([las], "cloud.las"),
            { coordinateStep: 1 },
          );
          const found = new Set(
            (await harness.octreeValues(id, ["position"])).map(
              (place: number[]) => place.join(),
            ),
          );
          return { points, places: found.size };
        },
        { low, high, corner },
      );
      expect(result).toEqual({ points: 12_001, places: 3 });
    });
  }

  test("at the last level, every position keeps a point, and only copies are left out", async ({
    lab,
  }) => {
    // 4,000 km wide: x gets a step of 4e6 / (2^31 - 8) m, and a box of level 30 is 3.7 mm on each side. In
    // one of them nine positions, 1 mm apart on y and z, 1,500 points each: the first 10,000 points would
    // hold only seven of them. The positions stay clear of the boxes' edges, where rounding could move them.
    const result = await lab.evaluate(async () => {
      const x = -2e6 + (2e8 + 1) * (4e6 / (2 ** 31 - 8));
      const mm = [3.726, 3.727, 3.728];
      const cluster = mm.flatMap((y) =>
        mm.flatMap((z) =>
          Array.from({ length: 1500 }, () => [x, y, z, 1, 2, 3]),
        ),
      );
      const las = harness.lasFromPoints(
        [[-2e6, 0, 0, 1, 2, 3], [2e6, 0, 0, 1, 2, 3], ...cluster],
        [0, 0, 0],
      );
      const { id } = await harness.convert(new File([las], "wide.las"));
      const positions = (await harness.octreeValues(id, ["position"])).map(
        (place: number[]) => place.join(),
      );
      return { points: positions.length, places: new Set(positions).size };
    });
    expect(result).toEqual({ points: 10_002, places: 11 });
  });

  test("a box of the last level with more distinct positions than a node holds is kept to one node's worth", async ({
    lab,
  }) => {
    // x is 2,000 km wide with a step of 1 m (2e9 steps, under 2^31, so not coarsened), and y and z have
    // steps of 1 mm: a box of level 30 is 1.86 m on each side, and 20,000 distinct positions fit in one.
    // The node keeps 10,000 of them, and the others are counted as left out.
    const result = await lab.evaluate(async () => {
      const cluster = Array.from({ length: 20_000 }, (_, i) => [
        -1e9 + 1863,
        1862.7 + (i % 140) / 1000,
        1862.7 + Math.floor(i / 140) / 1000,
        1,
        2,
        3,
      ]);
      const las = harness.lasFromPoints(
        [[-1e9, 0, 0, 1, 2, 3], [1e9, 0, 0, 1, 2, 3], ...cluster],
        [0, 0, 0],
        [1, 0.001, 0.001],
      );
      const converted = await harness.convert(
        new File([las], "anisotropic.las"),
      );
      const positions = (
        await harness.octreeValues(converted.id, ["position"])
      ).map((place: number[]) => place.join());
      return {
        points: positions.length,
        places: new Set(positions).size,
        error: converted.error ?? "",
      };
    });
    expect(result).toEqual({ points: 10_002, places: 10_002, error: "" });
  });

  test("octrees of one file with other options are kept next to each other", async ({
    lab,
  }) => {
    const result = await lab.evaluate(async () => {
      const file = new File([harness.makeLas({ points: 3000 })], "cloud.las");
      const made = [];
      for (const options of [
        {},
        { encoding: "meshopt" },
        { coordinateStep: 0.05 },
        { encoding: "meshopt" },
        {},
      ])
        made.push(await harness.convert(file, options));
      return {
        ids: made.map(({ id }) => id),
        cached: made.map(({ cached }) => cached),
        stored: (await harness.library.listOctrees()).length,
      };
    });
    expect(new Set(result.ids).size).toBe(3);
    expect(result.cached).toEqual([false, false, false, true, true]);
    expect(result.stored).toBe(3);
  });

  test("a Blob converts like the File of the same bytes, under the name it is given", async ({
    lab,
  }) => {
    const result = await lab.evaluate(async () => {
      const las = harness.makeLas({ points: 50_000, seed: 7 });
      const compared = await harness.convertAndCompare(new Blob([las]), las, {
        name: "harbour.las",
      });
      const again = await harness.converter.convert(
        new File([las], "other.las"),
      );
      const metadata = JSON.parse(
        await (
          await harness.library.openOctreeFile(again.id, "metadata.json")
        ).text(),
      );
      return {
        ...compared,
        sameId: again.id === compared.id,
        cached: again.cached,
        name: metadata.name,
      };
    });
    expect(result).toMatchObject({
      points: 50_000,
      identical: true,
      sameId: true,
      cached: true,
      name: "harbour",
    });
  });

  for (const options of [
    { wasm: "wasm64" },
    { outOfCore: true },
    { wasm: "wasm64", outOfCore: true },
  ]) {
    test(`with ${JSON.stringify(options)}`, async ({ lab }) => {
      const result = await lab.evaluate((given) => {
        const las = harness.makeLas({ points: 120_000 });
        return harness.convertAndCompare(
          new File([las], "cloud.las"),
          las,
          given,
        );
      }, options);
      expect(result).toMatchObject({
        points: 120_000,
        identical: true,
        firstDifference: null,
      });
    });
  }
});

test("metadata.json survives awkward names", async ({ lab }) => {
  const metadata = await lab.evaluate(async () => {
    const bytes = await (
      await fetch("/e2e/fixtures/format7.las")
    ).arrayBuffer();
    const result = await harness.convert(
      new File([bytes], 'a "quoted" név.LAS'),
    );
    return JSON.parse(
      await (
        await harness.library.openOctreeFile(result.id, "metadata.json")
      ).text(),
    );
  });
  expect(metadata.name).toBe('a "quoted" név');
  expect(metadata.attributes.at(-1)).toMatchObject({
    name: "Amplitude",
    description: 'quote " and \\ backslash',
    type: "float",
  });
});
