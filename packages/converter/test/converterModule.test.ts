import { describe, expect, it } from "vitest";
import {
  chooseBuild,
  memoryLimit,
  threadCount,
} from "../src/worker/converterModule.js";

describe("chooseBuild", () => {
  it("keeps wasm32 up to 100 million points", () => {
    expect(chooseBuild(100_000_000, true)).toBe("wasm32");
  });

  it("goes to wasm64 above 100 million points where the browser has it", () => {
    expect(chooseBuild(100_000_001, true)).toBe("wasm64");
  });

  it("keeps wasm32 above 100 million points where the browser has no wasm64", () => {
    expect(chooseBuild(100_000_001, false)).toBe("wasm32");
  });
});

describe("memoryLimit", () => {
  it.each([
    [0.25, 256],
    [2, 256],
    [4, 512],
    [8, 1024],
    [16, 2048],
    [32, 2048],
  ])(
    "gives %d GB of device memory a limit of %d MB, an eighth between 256 MB and 2 GB",
    (gigabytes, megabytes) => {
      expect(memoryLimit(gigabytes)).toBe(megabytes);
    },
  );

  it("takes 4 GB of device memory where the browser does not say", () => {
    expect(memoryLimit(undefined)).toBe(512);
  });
});

describe("threadCount", () => {
  it.each([
    [2, 1],
    [4, 3],
    [8, 7],
    [12, 11],
    [16, 15],
    [64, 28],
  ])("starts %i cores with %i threads", (cores, threads) => {
    expect(threadCount(cores)).toBe(threads);
  });

  it("leaves the pool room for the conversion, the writer, the OPFS proxy and one spare, on any number of cores", () => {
    for (let cores = 1; cores <= 128; cores++) {
      const pool = Math.min(32, Math.max(8, 3 * cores));
      expect(threadCount(cores) + 4).toBeLessThanOrEqual(pool);
    }
  });

  it("uses at least one thread and at most all cores but one, on any number of cores", () => {
    for (let cores = 1; cores <= 128; cores++) {
      const threads = threadCount(cores);
      expect(threads).toBeGreaterThanOrEqual(1);
      expect(threads).toBeLessThanOrEqual(Math.max(1, cores - 1));
    }
  });
});
