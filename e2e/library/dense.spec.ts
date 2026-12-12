import { expect, test } from "./harness.js";

/** Clouds whose points are nearly all in one place, as a single stray point far away makes of any scan. */
for (const spot of [5_000, 20_000]) {
  test(`${spot.toLocaleString("en-US")} points in 10 cm, between two that are 14 km apart, are all kept as they are`, async ({
    lab,
  }) => {
    const result = await lab.evaluate(async (count) => {
      let state = 12345;
      const next = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 2 ** 32;
      };
      const cluster = Array.from({ length: count }, () => [
        5070 + next() * 0.1,
        5070 + next() * 0.1,
        5070 + next() * 0.1,
        10,
        20,
        30,
      ]);
      const las = harness.lasFromPoints([
        [0, 0, 0, 1, 1, 1],
        [8000, 8000, 8000, 1, 1, 1],
        ...cluster,
      ]);
      return harness.convertAndCompare(new File([las], "spot.las"), las);
    }, spot);
    expect(result).toMatchObject({
      points: spot + 2,
      identical: true,
      firstDifference: null,
    });
  });
}

// In 1 MB fit 14,000 points: the cell that holds the scan needs finer grids, down to its last 7,000 points.
for (const memoryLimitMB of [undefined, 1]) {
  for (const wasm of ["wasm32", "wasm64"]) {
    test(`a scan and a point 2,000 km away, ${memoryLimitMB ?? "the default"} MB, ${wasm}: every point kept`, async ({
      lab,
    }) => {
      const result = await lab.evaluate(
        async (options) => {
          const las = harness.makeLas({ points: 300_000 });
          const view = new DataView(las);
          const FIRST_POINT_X = 227;
          const HEADER_MIN_X = 187;
          view.setInt32(FIRST_POINT_X, -2_000_000_000, true);
          view.setFloat64(HEADER_MIN_X, 500_000 - 2_000_000, true);
          harness.log.length = 0;
          const compared = await harness.convertAndCompare(
            new File([las], "stray.las"),
            las,
            options,
          );
          const largest = harness.log
            .map((line) => /the largest of ([\d',.]+) points/.exec(line)?.[1])
            .find(Boolean);
          return { ...compared, largest: Number(largest?.replace(/\D/g, "")) };
        },
        { wasm, outOfCore: true, ...(memoryLimitMB ? { memoryLimitMB } : {}) },
      );
      expect(result).toMatchObject({
        points: 300_000,
        identical: true,
        firstDifference: null,
      });
      expect(result.largest).toBeGreaterThan(0);
      if (memoryLimitMB) expect(result.largest).toBeLessThanOrEqual(14_000);
    });
  }
}

test("more points than a batch, 70,000 of them in a corner, in 4 MB: every point kept", async ({
  lab,
}) => {
  const result = await lab.evaluate(async () => {
    const las = harness.makeLas({
      points: 1_200_000,
      corner: 70_000,
      size: [80, 80, 80],
    });
    return harness.convertAndCompare(new File([las], "big.las"), las, {
      memoryLimitMB: 4,
    });
  });
  expect(result).toMatchObject({
    points: 1_200_000,
    identical: true,
    firstDifference: null,
  });
});
