import { afterEach, describe, expect, it, vi } from "vitest";
import { GpuPace } from "../src/viewer/gpu/gpuPace.js";
import { GpuPicture } from "../src/viewer/gpu/gpuPicture.js";
import type { GpuRenderer } from "../src/viewer/gpu/gpuRenderer.js";
import { gpuLimitsOf, gpuStartOf, halved } from "../src/viewer/device.js";
import type { OpenCloud } from "../src/viewer/openCloud.js";
import { randoms } from "./packedPointsFixture.js";

/** Milliseconds for so many points. */
type Cost = (points: number, random: () => number) => number;
const linear =
  (fixed: number, perMillion: number): Cost =>
  (points, random) =>
    fixed + (points / 1e6) * perMillion * (0.9 + random() * 0.2);
/** As the list of what is drawn takes whole nodes, of 300,000 points. */
const whole = (points: number, available: number) =>
  Math.max(3e5, Math.floor(Math.min(available, points) / 3e5) * 3e5);

describe("GpuPace before the GPU has been measured", () => {
  it("starts from the careful number while moving, and from all the points at rest", () => {
    const pace = new GpuPace(2e6);
    expect([pace.points, pace.pointsAtRest]).toEqual([2e6, Infinity]);
  });

  /** The number of points after each frame. */
  const fly = (cost: Cost, frames: number) => {
    const pace = new GpuPace(2e6);
    const random = randoms(5);
    const limits: number[] = [];
    for (let i = 0; i < frames; i++) {
      const points = whole(pace.points, 50e6);
      pace.add(cost(points, random), points);
      limits.push(pace.points);
    }
    return limits;
  };

  it("rises within 20 frames to 17 to 28 million points on a GPU that draws a million in 0.5 ms", () => {
    const limit = fly(linear(1.5, 0.5), 20).at(-1)!;
    expect(limit).toBeGreaterThan(17e6);
    expect(limit).toBeLessThan(28e6);
  });

  it("stays at most at two numbers on a fast GPU once it has risen", () => {
    expect(
      new Set(fly(linear(1.5, 0.5), 200).slice(20)).size,
    ).toBeLessThanOrEqual(2);
  });

  it("never rises above the careful number on a slow GPU", () => {
    expect(Math.max(...fly(linear(1.5, 8), 50))).toBeLessThanOrEqual(2e6);
  });
});

describe("GpuPace across stops", () => {
  /** Moving frames, then a few pictures at rest, again and again, as a person looks around: each frame counted once. */
  const stops = (
    cost: (points: number, stop: number, random: () => number) => number,
    count = 10,
    resting = true,
  ) => {
    const pace = new GpuPace(2e6);
    const random = randoms(3);
    const moving: number[] = [];
    const rest: number[] = [];
    let slowAfterStop = 0;
    for (let stop = 0; stop < count; stop++) {
      for (let i = 0; i < 120; i++) {
        const points = whole(pace.points, 50e6);
        const time = cost(points, stop, random);
        if (stop >= 2 && i < 30 && time > 16.7) slowAfterStop++;
        pace.add(time, points);
      }
      moving.push(pace.points);
      for (let i = 0; resting && i < 2 + (stop % 7); i++) {
        const points = whole(pace.pointsAtRest, 400e6);
        const time = cost(points, stop, random);
        if (i === 0) rest.push(time);
        pace.addAtRest(time, points);
      }
    }
    return { moving, rest, slowAfterStop };
  };

  it("keeps the moving budget where points cost more the more they are, and finds the picture at rest", () => {
    const cost = (points: number, _: number, random: () => number) =>
      1.5 + 0.5 * (points / 1e6) ** 1.3 * (0.9 + random() * 0.2);
    const { moving, rest } = stops(cost);
    // As if the camera had never stopped: if pictures at rest counted as moving frames, the number while moving would fall from 11.5 to 4.5 million.
    expect(moving).toEqual(stops(cost, 10, false).moving);
    for (const time of rest.slice(3)) {
      expect(time).toBeGreaterThan(0.7 * 150);
      expect(time).toBeLessThan(1.3 * 150);
    }
  });

  it("keeps the moving budget where the window costs much without points", () => {
    const cost = (points: number, _: number, random: () => number) =>
      linear(9, 0.5)(points, random);
    const { moving, rest, slowAfterStop } = stops(cost);
    expect(moving).toEqual(stops(cost, 10, false).moving);
    expect(slowAfterStop).toBe(0);
    for (const time of rest.slice(3)) expect(time).toBeLessThan(1.3 * 150);
  });

  it("draws less at rest at once when the GPU has become slower while moving", () => {
    const { rest } = stops(
      (points, stop, random) => linear(1.5, stop >= 5 ? 3 : 1)(points, random),
      6,
    );
    expect(rest[5]).toBeLessThan(1.5 * 150);
  });
});

/** A GPU that does its frames one after another, each taking `cost`, and measures those that it was given alone. */
class FakeGpu {
  static measuredFrames = 0;
  readonly canvas = { hidden: true };
  time: number | null = null;
  pointsDrawn = 0;
  measured = 0;
  measuredStill = false;
  doneAt = 0;
  workMs = 0;
  readonly submitted: {
    readonly at: number;
    readonly still: boolean;
    readonly points: number;
  }[] = [];
  private readonly queue: {
    readonly began: number;
    readonly end: number;
    readonly points: number;
    readonly still: boolean;
    readonly alone: boolean;
  }[] = [];
  now = 0;

  constructor(private readonly cost: (points: number) => number) {}

  get busy(): boolean {
    return this.queue.length >= 2;
  }

  get idle(): boolean {
    return this.queue.length === 0;
  }

  runTo(now: number): void {
    this.now = now;
    while (this.queue.length > 0 && this.queue[0]!.end <= now) {
      const frame = this.queue.shift()!;
      this.doneAt = frame.end;
      if (!frame.alone) continue;
      [this.time, this.pointsDrawn, this.measuredStill] = [
        frame.end - frame.began,
        frame.points,
        frame.still,
      ];
      this.measured = ++FakeGpu.measuredFrames;
    }
  }

  draw(
    view: { readonly still: boolean },
    table: { readonly points: number } | null,
  ): void {
    const points = table?.points ?? 0;
    const start = Math.max(this.now, this.queue.at(-1)?.end ?? 0);
    const end = start + this.cost(points);
    this.workMs += end - start;
    this.queue.push({
      began: this.now,
      end,
      points,
      still: view.still,
      alone: this.queue.length === 0,
    });
    this.submitted.push({ at: this.now, still: view.still, points });
  }
}

/** Runs the picture on ticks of 16 ms, with a table of at most `available` points whose version `version` gives. */
function run(
  gpu: FakeGpu,
  picture: GpuPicture,
  ticks: {
    readonly from: number;
    readonly to: number;
    readonly moving: (now: number) => boolean;
    readonly version: (now: number) => number;
  },
  available = 50e6,
) {
  const limits: number[] = [];
  let now = ticks.from;
  const open = {
    onGpu: {
      tableFor: (limit: number) => (
        limits.push(limit),
        { version: ticks.version(now), points: Math.min(available, limit) }
      ),
      points: {},
    },
    cloud: { material: { elevationRange: [0, 1], intensityRange: [0, 65535] } },
  } as unknown as OpenCloud;
  const camera = { near: 0.1 } as never;
  for (; now < ticks.to; now += 16) {
    gpu.runTo(now);
    picture.draw(gpu as unknown as GpuRenderer, open, {
      camera,
      display: { colour: "rgb", pointSize: 1, eyeDomeLighting: false },
      moving: ticks.moving(now),
      now,
      pixelRatio: 1,
      wake() {},
    });
  }
  return limits;
}

describe("GpuPicture", () => {
  afterEach(() => vi.restoreAllMocks());

  it("gives the pace each measured frame once, however many ticks read it", () => {
    const add = vi.spyOn(GpuPace.prototype, "add");
    const addAtRest = vi.spyOn(GpuPace.prototype, "addAtRest");
    const gpu = new FakeGpu((points) => 1.5 + (points / 1e6) * 0.5);
    const picture = new GpuPicture(() => 2e6);
    // A second of moving, then a picture at rest and nothing new for a while: the loop goes on, as while nodes are on their way.
    run(gpu, picture, {
      from: 0,
      to: 2000,
      moving: (now) => now < 1000,
      version: (now) => (now < 1000 ? Math.floor(now / 16) : 1e6),
    });
    expect(add.mock.calls.length + addAtRest.mock.calls.length).toBe(
      gpu.submitted.length,
    );
  });

  it("does not draw everything before the GPU has been measured, and measures a GPU that has frames under way all the time", () => {
    const gpu = new FakeGpu((points) => 1.5 + (points / 1e6) * 38.5);
    const picture = new GpuPicture(() => 2e6);
    const before = FakeGpu.measuredFrames;
    const limits = run(gpu, picture, {
      from: 0,
      to: 4000,
      moving: () => true,
      version: (now) => Math.floor(now / 16),
    });
    expect(limits[0]).toBe(2e6);
    expect(FakeGpu.measuredFrames - before).toBeGreaterThanOrEqual(3);
    // Then at the floor, about 40 ms: one frame in thirty waits for the GPU, the others overlap.
    expect(gpu.submitted.length).toBeGreaterThan(80);
  });

  /** Five seconds at rest while nodes arrive in every tick, on a GPU whose frames take `frameMs`. */
  const atRest = (frameMs: number) => {
    const gpu = new FakeGpu(() => frameMs);
    run(gpu, new GpuPicture(() => 2e6), {
      from: 0,
      to: 5000,
      moving: () => false,
      version: (now) => Math.floor(now / 16),
    });
    return { share: gpu.workMs / 5000, draws: gpu.submitted.length };
  };

  it("keeps a slow GPU busy at most 0.4 of the time while nodes arrive at rest", () => {
    expect(atRest(150).share).toBeLessThanOrEqual(0.4);
  });

  it("draws a fast GPU at least 40 times in 5 seconds while nodes arrive at rest", () => {
    expect(atRest(20).draws).toBeGreaterThanOrEqual(40);
  });

  it("draws at once when the camera stops, and the last arrival soon after the others", () => {
    // About 4 million points while moving, and 126 ms for all 50 million at rest.
    const gpu = new FakeGpu((points) => 1.5 + (points / 1e6) * 2.5);
    run(gpu, new GpuPicture(() => 2e6), {
      from: 0,
      to: 5000,
      moving: (now) => now < 1000,
      version: (now) => (now < 1000 ? 1 : Math.floor(Math.min(now, 3000) / 16)),
    });
    const firstStill = gpu.submitted.find(({ still }) => still)!;
    expect(firstStill.at).toBeLessThan(1000 + 16);
    const last = gpu.submitted.at(-1)!;
    expect(last.at).toBeGreaterThanOrEqual(3000);
    expect(last.at).toBeLessThanOrEqual(3000 + 3 * 130 + 100);
  });

  it("lets moving frames overlap on a cloud too small for the pace to learn from", () => {
    // 300,000 points, under what the pace measures, and 20 ms a frame for a large window: waiting for an idle GPU would halve the frames.
    const gpu = new FakeGpu(() => 20);
    run(
      gpu,
      new GpuPicture(() => 2e6),
      {
        from: 0,
        to: 1000,
        moving: () => true,
        version: (now) => Math.floor(now / 16),
      },
      3e5,
    );
    expect(gpu.submitted.length).toBeGreaterThanOrEqual(45);
  });

  it("asks for the starting number again when the GPU changes", () => {
    const starts = [2e6, 1e6];
    const picture = new GpuPicture(() => starts.shift()!);
    const moving = { from: 0, to: 16, moving: () => true, version: () => 1 };
    expect(run(new FakeGpu(() => 5), picture, moving)[0]).toBe(2e6);
    expect(run(new FakeGpu(() => 5), picture, moving)[0]).toBe(1e6);
  });
});

describe("gpuStartOf", () => {
  const device = { memory: 8, cores: 10, touch: false };

  it("is the careful number on a new GPU, and half of it after the GPU has given up", () => {
    const limits = gpuLimitsOf(device);
    expect(gpuStartOf(limits, device)).toBe(2e6);
    expect(gpuStartOf(halved(limits), device)).toBe(1e6);
    expect(gpuStartOf(halved(halved(halved(limits))), device)).toBe(250_000);
  });
});

describe("GpuPace", () => {
  it("starts from all the points, moving and at rest, when it is given no careful number", () => {
    const pace = new GpuPace(Infinity);
    expect([pace.points, pace.pointsAtRest]).toEqual([Infinity, Infinity]);
  });

  it("finds as many points as fit in the time, stays there, and lets the resting picture have more", () => {
    const pace = new GpuPace(Infinity);
    const random = randoms(5);
    // 0.5 ms for a million points, give or take a tenth.
    const limits = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const points = Math.min(50e6, pace.points);
      pace.add(1.5 + (points / 1e6) * 0.5 * (0.9 + random() * 0.2), points);
      if (i > 20) limits.add(pace.points);
    }
    expect(pace.points).toBeGreaterThan(17e6);
    expect(pace.points).toBeLessThan(28e6);
    expect(limits.size).toBeLessThanOrEqual(2);
    expect(pace.pointsAtRest).toBeGreaterThan(200e6);
  });

  it("lets the resting picture of a slow GPU come to rest", () => {
    const pace = new GpuPace(Infinity);
    const random = randoms(7);
    const limits = new Set<number>();
    for (let i = 0; i < 300; i++) {
      const points = Math.min(50e6, pace.pointsAtRest);
      pace.addAtRest(
        1.5 + (points / 1e6) * 8 * (0.97 + random() * 0.06),
        points,
      );
      if (i > 5) limits.add(pace.pointsAtRest);
    }
    expect(limits.size).toBe(1);
    expect(pace.pointsAtRest).toBeLessThan(22e6);
  });
});

describe("GpuPace on GPUs that its model does not fit", () => {
  /** Milliseconds for so many points in frame `i`. */
  type Gpu = (points: number, i: number, random: () => number) => number;
  /** As the list of what is drawn takes whole nodes, here of 300,000 points. Changes and slow frames are counted from frame 500. */
  const fly = (gpu: Gpu, seed = 3, frames = 1500) => {
    const pace = new GpuPace(Infinity);
    const random = randoms(seed);
    const limits: number[] = [];
    let slow = 0;
    for (let i = 0; i < frames; i++) {
      const points = Math.max(
        3e5,
        Math.floor(Math.min(50e6, pace.points) / 3e5) * 3e5,
      );
      const time = gpu(points, i, random);
      if (i >= 500 && time > 16.7) slow++;
      pace.add(time, points);
      limits.push(pace.points);
    }
    const last = limits.slice(500);
    return {
      changes: last.filter((limit, i) => i > 0 && limit !== last[i - 1]).length,
      points: pace.points,
      slow,
    };
  };
  const linear =
    (fixed: number, perMillion: number): Gpu =>
    (points, _, random) =>
      fixed + (points / 1e6) * perMillion * (0.9 + random() * 0.2);
  const gpus: Record<string, Gpu> = {
    "more to do without points, as in a large window": linear(9, 0.5),
    "points that cost more the more they are": (points, _, random) =>
      1.5 + 0.5 * (points / 1e6) ** 1.3 * (0.9 + random() * 0.2),
    "points that cost less the more they are": (points, _, random) =>
      1.5 + 2 * (points / 1e6) ** 0.7 * (0.9 + random() * 0.2),
    "a frame in five three times as long": (points, i, random) =>
      linear(1.5, 0.5)(points, i, random) * (i % 5 === 0 ? 3 : 1),
    "a clock that follows the load": (() => {
      let clock = 1;
      return (points: number) => {
        const time = 1.5 + ((points / 1e6) * 0.5) / clock;
        clock = clock * 0.7 + (0.4 + 0.6 * Math.min(1, time / 16)) * 0.3;
        return time;
      };
    })(),
  };
  for (const [name, gpu] of Object.entries(gpus)) {
    it(`does not go back and forth: ${name}`, () => {
      const { changes, slow } = fly(gpu);
      expect(changes).toBe(0);
      expect(slow).toBeLessThan(15);
    });
  }

  const SEEDS = [1, 2, 3, 4, 5];

  it.each(
    SEEDS.flatMap((seed) =>
      [0.05, 0.1, 0.2, 0.3].map((rate) => ({ seed, rate })),
    ),
  )(
    "changes its number at most 8 times in 1000 frames where a share of $rate of the frames is three times as long at random (seed $seed)",
    ({ seed, rate }) => {
      expect(
        fly(
          (points, i, random) =>
            linear(1.5, 0.5)(points, i, random) * (random() < rate ? 3 : 1),
          seed,
        ).changes,
      ).toBeLessThanOrEqual(8);
    },
  );

  it.each(SEEDS)(
    "changes its number at most 4 times in 1000 frames on a GPU of two speeds (seed %s)",
    (seed) => {
      expect(
        fly(
          (points, _, random) =>
            1.5 + (points / 1e6) * 0.5 * (random() < 0.5 ? 1 : 2.5),
          seed,
        ).changes,
      ).toBeLessThanOrEqual(4);
    },
  );

  it("draws less within a few frames when the GPU becomes slower", () => {
    expect(
      fly((points, i, random) =>
        linear(1.5, i >= 600 ? 1.5 : 0.5)(points, i, random),
      ).slow,
    ).toBeLessThanOrEqual(3);
  });

  it("draws more again when the GPU becomes fast", () => {
    expect(
      fly((points, i, random) =>
        linear(1.5, i >= 600 ? 0.5 : 1.5)(points, i, random),
      ).points,
    ).toBeGreaterThan(17e6);
  });

  it("comes back from a GPU that stopped for a moment", () => {
    expect(
      fly(
        (points, i, random) =>
          linear(1.5, 0.5)(points, i, random) * (i >= 200 && i < 203 ? 30 : 1),
      ).points,
    ).toBeGreaterThan(17e6);
  });

  it("comes back from a GPU that was slow for 300 frames", () => {
    expect(
      fly((points, i, random) =>
        linear(1.5, i < 300 ? 12 : 0.5)(points, i, random),
      ).points,
    ).toBeGreaterThan(17e6);
  });
});

describe("GpuPace frame by frame, a million points each, at 2.5 ms when the GPU takes a microsecond a point", () => {
  /** `count` frames of a million points that took `ms` each: a point costs `ms - 1.5` millionths of a millisecond, the 1.5 being what a frame takes without points. */
  const frames = (pace: GpuPace, ms: number, count: number) => {
    for (let i = 0; i < count; i++) pace.add(ms, 1e6);
  };

  it("says that it learned from a frame of exactly half a million points, and from no fewer", () => {
    const pace = new GpuPace(2e6);
    expect([pace.add(2.5, 499_999), pace.add(2.5, 500_000)]).toEqual([
      false,
      true,
    ]);
  });

  it("says that it learned from a picture at rest of exactly half a million points, and from no fewer", () => {
    const pace = new GpuPace(2e6);
    frames(pace, 2.5, 1);
    expect([
      pace.addAtRest(2.5, 499_999),
      pace.addAtRest(2.5, 500_000),
    ]).toEqual([false, true]);
  });

  it("says that it learned from every frame, the first and those that change nothing", () => {
    const pace = new GpuPace(2e6);
    expect([1, 2, 3].map(() => pace.add(2.5, 1e6))).toEqual([true, true, true]);
  });

  it("draws what fits in 11 ms once a frame has said what a point costs", () => {
    const pace = new GpuPace(2e6);
    frames(pace, 2.5, 1);
    expect(pace.points).toBe(11e6);
  });

  it("waits eight frames after a change, and then follows a GPU that has become 1.4 times as slow: 7 of them", () => {
    const pace = new GpuPace(2e6);
    frames(pace, 2.5, 1);
    frames(pace, 2.9, 7);
    expect(pace.points).toBe(11e6);
  });

  it("waits eight frames after a change, and then follows a GPU that has become 1.4 times as slow: 8 of them", () => {
    const pace = new GpuPace(2e6);
    frames(pace, 2.5, 1);
    frames(pace, 2.9, 8);
    expect(pace.points).toBeCloseTo(11 / 1.4e-6, -3);
  });

  it("draws less at once, not after eight frames, when three frames in a row took more than 1.5 times as long as expected", () => {
    const pace = new GpuPace(2e6);
    frames(pace, 2.5, 20);
    frames(pace, 2.8, 6);
    // A change was made just now; the three slow frames come before the next could be.
    frames(pace, 6.5, 3);
    expect(pace.points).toBeCloseTo(11 / 5e-6, -3);
  });

  it("tries more points again 60 frames after it drew fewer, when the frames have become cheap", () => {
    const pace = new GpuPace(2e6);
    frames(pace, 2.5, 20);
    frames(pace, 1.6, 45);
    expect(pace.points).toBeCloseTo(110e6, -3);
  });

  it("waits twice as long for more points when it drew fewer after trying more", () => {
    const pace = new GpuPace(2e6);
    frames(pace, 2.5, 20);
    frames(pace, 1.6, 45);
    frames(pace, 4, 20);
    frames(pace, 1.6, 100);
    expect(pace.points).toBe(4.4e6);
  });

  it("tries more points again after that wait, when the frames are cheap", () => {
    const pace = new GpuPace(2e6);
    frames(pace, 2.5, 20);
    frames(pace, 1.6, 45);
    frames(pace, 4, 20);
    frames(pace, 1.6, 130);
    expect(pace.points).toBeCloseTo(110e6, -3);
  });

  it("does not wait twice as long again when it drew fewer twice in a row", () => {
    const pace = new GpuPace(2e6);
    frames(pace, 2.5, 20);
    frames(pace, 1.6, 45);
    frames(pace, 4, 10);
    frames(pace, 8, 10);
    frames(pace, 1.6, 130);
    expect(pace.points).toBeCloseTo(110e6, -3);
  });

  describe("at rest, with a moving frame measured at a microsecond a point", () => {
    const measured = () => {
      const pace = new GpuPace(2e6);
      frames(pace, 2.5, 20);
      return pace;
    };

    it("is given 150 ms before a picture says otherwise", () => {
      expect(measured().pointsAtRest).toBe(150e6);
    });

    it("changes nothing for a picture that took 1.1 times what was expected", () => {
      const pace = measured();
      pace.addAtRest(2.6, 1e6);
      expect(pace.pointsAtRest).toBe(150e6);
    });

    it("says that it learned from a picture that changes nothing", () => {
      expect(measured().addAtRest(2.6, 1e6)).toBe(true);
    });

    it("draws fewer points at rest, as many as fit 150 ms at the cost of a point halfway to twice as much", () => {
      const pace = measured();
      expect([pace.addAtRest(3.5, 1e6), pace.pointsAtRest]).toEqual([
        true,
        150e6 / Math.SQRT2,
      ]);
    });
  });
});
