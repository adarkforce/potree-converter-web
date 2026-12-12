import { describe, expect, it } from "vitest";
import {
  gpuLimitsOf,
  halved,
  limitsOf,
  pointsFor,
} from "../src/viewer/device.js";

describe("the most points on the GPU", () => {
  const most = (memory: number | undefined, touch = false) =>
    gpuLimitsOf({ memory, cores: 8, touch }).points.most;

  it.each([
    [32, 50e6],
    [16, 35.2e6],
    [8, 17.6e6],
  ])("for a computer with %s GB is %s", (memory, points) => {
    expect(most(memory)).toBeCloseTo(points, -3);
  });

  it("for a computer that does not say its memory is that of one with 8 GB", () => {
    expect(most(undefined)).toBe(most(8));
  });

  it("for a phone with 2 GB is 1.65 million", () => {
    expect(most(2, true)).toBeCloseTo(1.65e6, -3);
  });

  it("is halved after the GPU has given up", () => {
    expect(
      halved(gpuLimitsOf({ memory: 32, cores: 8, touch: false })).points.most,
    ).toBe(25e6);
  });
});

describe("the points that 60 MB hold", () => {
  it.each([
    [undefined, 1.65e6],
    [13, 1.65e6],
    [33, 1e6],
  ])(
    "at %s bytes a point measured are %s, never planned with less than 20 bytes",
    (measured, points) => {
      expect(pointsFor(60e6, measured)).toBeCloseTo(points);
    },
  );
});

describe("the careful limits of a device", () => {
  it("for a computer with 8 GB and 8 cores are 800 MB, 10 million points at most and 12 requests", () => {
    expect(limitsOf({ memory: 8, cores: 8, touch: false })).toEqual({
      points: { least: 250_000, first: 2_000_000, most: 10e6 },
      bytes: 800e6,
      pixels: 10e6,
      decoders: 4,
      requests: 12,
    });
  });

  it("for a computer with 16 GB and 16 cores keep 800 MB and 6 decoders, their ceilings", () => {
    expect(limitsOf({ memory: 16, cores: 16, touch: false })).toEqual({
      points: { least: 250_000, first: 2_000_000, most: 10e6 },
      bytes: 800e6,
      pixels: 10e6,
      decoders: 6,
      requests: 12,
    });
  });

  it("for a computer with 4 GB and 4 cores draw 3 million pixels, start with 1 million points and ask for 8 files", () => {
    expect(limitsOf({ memory: 4, cores: 4, touch: false })).toEqual({
      points: { least: 250_000, first: 1_000_000, most: 5e6 },
      bytes: 400e6,
      pixels: 3e6,
      decoders: 2,
      requests: 8,
    });
  });

  it("for a computer with 7 cores start with 1 million points and ask for 8 files", () => {
    const limits = limitsOf({ memory: 8, cores: 7, touch: false });
    expect([limits.points.first, limits.requests]).toEqual([1_000_000, 8]);
  });

  it("for a computer with 1 core has one decoder", () => {
    expect(limitsOf({ memory: 8, cores: 1, touch: false }).decoders).toBe(1);
  });

  it("for a phone with 2 GB and 4 cores are 96 MB, 600,000 points to start and 8 requests", () => {
    expect(limitsOf({ memory: 2, cores: 4, touch: true })).toEqual({
      points: { least: 250_000, first: 600_000, most: 1_200_000 },
      bytes: 96e6,
      pixels: 3e6,
      decoders: 2,
      requests: 8,
    });
  });

  it("for a phone with 8 GB and 16 cores draw 3 million pixels and ask for 8 files", () => {
    const limits = limitsOf({ memory: 8, cores: 16, touch: true });
    expect([limits.pixels, limits.requests, limits.bytes]).toEqual([
      3e6, 8, 384e6,
    ]);
  });

  it("for a device with almost no memory are 48 MB", () => {
    expect(limitsOf({ memory: 0.1, cores: 4, touch: false }).bytes).toBe(48e6);
  });

  it("for a phone with 4 GB and 4 cores draw 3 million pixels", () => {
    expect(limitsOf({ memory: 4, cores: 4, touch: true }).pixels).toBe(3e6);
  });
});

describe("the limits on the GPU", () => {
  it("for a computer with 8 GB and 4 cores ask for 12 files at a time", () => {
    expect(gpuLimitsOf({ memory: 8, cores: 4, touch: false }).requests).toBe(
      12,
    );
  });

  it("for a computer with 8 GB and 8 cores ask for 32 files at a time", () => {
    expect(gpuLimitsOf({ memory: 8, cores: 8, touch: false }).requests).toBe(
      32,
    );
  });

  it("for a phone with 8 GB and 16 cores ask for 12 files at a time", () => {
    expect(gpuLimitsOf({ memory: 8, cores: 16, touch: true }).requests).toBe(
      12,
    );
  });
});

describe("the limits after the GPU has given up", () => {
  it("halve the bytes, the pixels and the first points, and keep the least", () => {
    expect(halved(limitsOf({ memory: 8, cores: 8, touch: false }))).toEqual({
      points: { least: 250_000, first: 1_000_000, most: 5e6 },
      bytes: 400e6,
      pixels: 5e6,
      decoders: 4,
      requests: 12,
    });
  });

  it("do not go under the least points to start with", () => {
    const limits = limitsOf({ memory: 1, cores: 4, touch: true });
    expect(halved(limits).points.first).toBe(300_000);
  });
});
