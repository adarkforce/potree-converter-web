import { describe, expect, it } from "vitest";
import { type FrameTiming, Quality } from "../src/viewer/quality.js";

const LIMITS = { least: 250_000, first: 2_000_000, most: 10_000_000 };

type Device = {
  readonly hertz: number;
  /** Points a millisecond. */
  readonly speed: number;
  /** Milliseconds between frames that other things impose. */
  readonly outside?: (second: number) => number;
};

/** Draws for a while as a screen does, at its own refreshes only. Returns the points at each second. */
function run(
  quality: Quality,
  device: Device,
  seconds: number,
  full = true,
  still = false,
): number[] {
  const refresh = 1000 / device.hertz;
  const history: number[] = [];
  for (let now = 0; now < seconds * 1000;) {
    const drawing =
      2 + (quality.points * quality.resolution ** 2) / device.speed;
    const interval =
      Math.ceil(
        Math.max(drawing, device.outside?.(now / 1000) ?? 0) / refresh - 1e-6,
      ) * refresh;
    now += interval;
    quality.add({ interval, work: 2, full, still });
    history[Math.floor(now / 1000)] = quality.points;
  }
  return history;
}

const changes = (history: readonly number[]) =>
  history.filter((points, i) => i > 0 && points !== history[i - 1]).length;

describe("Quality", () => {
  for (const hertz of [60, 90, 120]) {
    it(`settles on what a slow device draws smoothly at ${hertz} Hz, and stays there`, () => {
      const quality = new Quality(LIMITS);
      const speed = 60_000;
      const history = run(quality, { hertz, speed }, 300);
      const settled = history.slice(60);
      // Between a third and all of what fits in two refreshes at 120 Hz, or one at 60.
      expect(Math.min(...settled)).toBeGreaterThan(speed * 14 * 0.45);
      expect(quality.points).toBeLessThan(speed * 24 * 1.25);
      expect(changes(settled)).toBeLessThan(16);
    });
  }

  it("uses what a fast device can draw, and no more than it may", () => {
    const quality = new Quality(LIMITS);
    run(quality, { hertz: 60, speed: 5_000_000 }, 60);
    expect(quality.points).toBe(LIMITS.most);
  });

  it("does not ask for more than the view has to show", () => {
    const quality = new Quality(LIMITS);
    run(quality, { hertz: 60, speed: 5_000_000 }, 60, false);
    expect(quality.points).toBe(LIMITS.first);
  });

  it("recovers within half a minute from another program's burst", () => {
    const quality = new Quality(LIMITS);
    const device = {
      hertz: 60,
      speed: 200_000,
      outside: (second: number) => (second < 6 ? 50 : 0),
    };
    run(quality, device, 36);
    expect(quality.points).toBeGreaterThanOrEqual(LIMITS.first * 0.9);
  });

  it("keeps the picture on a screen that shows 30 frames a second whatever is drawn", () => {
    const quality = new Quality(LIMITS);
    const history = run(
      quality,
      { hertz: 60, speed: 1_000_000, outside: () => 33 },
      300,
    );
    const reduced = history.filter(
      (points) => points < LIMITS.first * 0.9,
    ).length;
    expect(reduced).toBeLessThan(30);
    expect(quality.resolution).toBe(1);
  });

  /** Thirty seconds on a slow device of the person's own 5 million points. */
  const chosenOnSlowDevice = () => {
    const quality = new Quality(LIMITS);
    quality.choose(5_000_000);
    const history = run(quality, { hertz: 60, speed: 100_000 }, 30);
    return { quality, history };
  };

  it("leaves the person's own number alone on a slow device, and lowers the resolution instead", () => {
    const { quality, history } = chosenOnSlowDevice();
    expect(new Set(history)).toEqual(new Set([5_000_000]));
    expect(quality.resolution).toBeLessThan(1);
  });

  it("goes back to its own number and the full resolution when the person's number is taken away", () => {
    const { quality } = chosenOnSlowDevice();
    quality.choose(null);
    expect(quality.points).toBeLessThanOrEqual(LIMITS.first);
    expect(quality.resolution).toBe(1);
  });

  it("asks for frames at rest while a full view may get more points, and stops when it has them", () => {
    const quality = new Quality(LIMITS);
    expect(quality.wantsMore).toBe(false);
    run(quality, { hertz: 60, speed: 5_000_000 }, 0.2);
    expect(quality.wantsMore).toBe(true);
    run(quality, { hertz: 60, speed: 5_000_000 }, 60);
    expect(quality.points).toBe(LIMITS.most);
    expect(quality.wantsMore).toBe(false);
  });

  it("does not ask for frames at rest when the view has nothing more to show", () => {
    const quality = new Quality(LIMITS);
    run(quality, { hertz: 60, speed: 5_000_000 }, 5, false);
    expect(quality.wantsMore).toBe(false);
  });

  it("gives up a trial at rest when the pace is neither smooth nor slow", () => {
    const quality = new Quality(LIMITS);
    // About 21 ms a frame at 240 Hz: above smooth, below slow, so no step up and no cut.
    run(quality, { hertz: 240, speed: 1e12, outside: () => 20 }, 5);
    expect([quality.points, quality.wantsMore]).toEqual([LIMITS.first, false]);
  });

  it("at rest, gets from the first number to a fast device's most within two seconds", () => {
    const quality = new Quality(LIMITS);
    const history = run(
      quality,
      { hertz: 60, speed: 5_000_000 },
      2,
      true,
      true,
    );
    expect(history.at(-1)).toBe(LIMITS.most);
  });

  it("at rest, still stops below what a slow device draws smoothly", () => {
    const quality = new Quality(LIMITS);
    const speed = 60_000;
    run(quality, { hertz: 60, speed }, 60, true, true);
    expect(quality.points).toBeLessThan(speed * 24 * 1.25);
  });
});

/** One judged period of frames that all take `interval` milliseconds: 20 ms is neither smooth nor slow, 16 is smooth, 30 is slow. */
function period(
  quality: Quality,
  interval: number,
  over: Partial<FrameTiming> = {},
): void {
  const frames = Math.max(8, Math.ceil(400 / interval));
  for (let i = 0; i < frames; i++)
    quality.add({ interval, work: 2, full: true, ...over });
}

const periods = (
  quality: Quality,
  count: number,
  interval: number,
  over: Partial<FrameTiming> = {},
) => {
  for (let i = 0; i < count; i++) period(quality, interval, over);
};

describe("Quality, one period at a time", () => {
  it("steps up by a quarter after three smooth periods", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 3, 16);
    expect([quality.points, quality.resolution]).toEqual([2_500_000, 1]);
  });

  it("does not step up after two smooth periods", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 2, 16);
    expect(quality.points).toBe(2_000_000);
  });

  it("steps up by a quarter at most, and not above what is worth showing", () => {
    const quality = new Quality(LIMITS);
    quality.aimFor(2_200_000);
    periods(quality, 3, 16);
    expect(quality.points).toBe(2_200_000);
  });

  it("cuts to 70 percent after two slow periods", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 2, 30);
    expect([quality.points, quality.resolution]).toEqual([1_400_000, 1]);
  });

  it("does not cut after one slow period", () => {
    const quality = new Quality(LIMITS);
    period(quality, 30);
    expect(quality.points).toBe(2_000_000);
  });

  it("does not step up after smooth frames whose own work takes 11 ms", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 3, 16, { work: 11 });
    expect(quality.points).toBe(2_000_000);
  });

  it("steps up after smooth frames whose own work takes 10 ms", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 3, 16, { work: 10 });
    expect(quality.points).toBe(2_500_000);
  });

  it("steps up after one smooth period when the camera is still, to twice the points", () => {
    const quality = new Quality(LIMITS);
    period(quality, 16, { still: true });
    expect(quality.points).toBe(4_000_000);
  });

  it("does not step up after one smooth period when only some frames say the camera is still", () => {
    const quality = new Quality(LIMITS);
    quality.add({ interval: 16, work: 2, full: true, still: true });
    period(quality, 16);
    expect(quality.points).toBe(2_000_000);
  });

  it("does not step up after one smooth period of frames that do not say if the camera is still", () => {
    const quality = new Quality(LIMITS);
    period(quality, 16);
    expect(quality.points).toBe(2_000_000);
  });

  it("does not step up when one frame of the last smooth period had nothing more to show", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 2, 16);
    quality.add({ interval: 16, work: 2, full: false });
    period(quality, 16);
    expect(quality.points).toBe(2_000_000);
  });

  it("lets one slow frame in four pass", () => {
    const quality = new Quality(LIMITS);
    for (let i = 0; i < 2; i++) {
      for (let f = 0; f < 4; f++)
        quality.add({ interval: 40, work: 2, full: true });
      for (let f = 0; f < 15; f++)
        quality.add({ interval: 16, work: 2, full: true });
    }
    expect(quality.points).toBe(2_000_000);
  });

  it("judges a period slow when more than one frame in four is slow", () => {
    const quality = new Quality(LIMITS);
    for (let i = 0; i < 2; i++) {
      for (let f = 0; f < 6; f++)
        quality.add({ interval: 40, work: 2, full: true });
      for (let f = 0; f < 10; f++)
        quality.add({ interval: 16, work: 2, full: true });
    }
    expect(quality.points).toBe(1_400_000);
  });

  it("judges a period of eight frames that take 400 ms", () => {
    const quality = new Quality(LIMITS);
    for (let f = 0; f < 16; f++)
      quality.add({ interval: 50, work: 2, full: true });
    expect(quality.points).toBe(1_400_000);
  });

  it("does not judge a period of fewer than eight frames", () => {
    const quality = new Quality(LIMITS);
    for (let f = 0; f < 14; f++)
      quality.add({ interval: 100, work: 2, full: true });
    expect(quality.points).toBe(2_000_000);
  });

  it("judges 24 ms a frame as not slow, and keeps the points", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 4, 24);
    expect(quality.points).toBe(2_000_000);
  });

  it("judges 18 ms a frame as smooth, and draws more points", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 3, 18);
    expect(quality.points).toBe(2_500_000);
  });

  it("does not judge frames that came before the person's number changed", () => {
    const quality = new Quality(LIMITS);
    for (let f = 0; f < 7; f++)
      quality.add({ interval: 100, work: 2, full: true });
    quality.choose(1_000_000);
    quality.choose(null);
    for (let f = 0; f < 15; f++)
      quality.add({ interval: 100, work: 2, full: true });
    expect(quality.points).toBe(2_000_000);
  });

  it("does not aim for more points than it has", () => {
    const quality = new Quality(LIMITS);
    quality.aimFor(1_000_000);
    expect(quality.points).toBe(1_000_000);
  });

  it("starts a period again after the person's number changes", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 2, 16);
    for (let f = 0; f < 7; f++)
      quality.add({ interval: 16, work: 2, full: true });
    quality.choose(1_000_000);
    quality.choose(null);
    period(quality, 16);
    expect(quality.points).toBe(2_000_000);
  });

  it("lowers the picture instead of the points when it is already at the least points", () => {
    const quality = new Quality({ ...LIMITS, first: LIMITS.least });
    periods(quality, 2, 30);
    expect([quality.points, quality.resolution]).toEqual([250_000, 0.7]);
  });

  it("keeps the person's number in its own level when the frames are smooth", () => {
    const quality = new Quality(LIMITS);
    quality.choose(1_000_000);
    periods(quality, 3, 16);
    quality.choose(null);
    expect(quality.points).toBe(2_000_000);
  });

  it("stops at the coarsest picture when the person's number is slow and the frames get a little faster", () => {
    const quality = new Quality(LIMITS);
    quality.choose(5_000_000);
    periods(quality, 2, 30);
    periods(quality, 2, 25);
    periods(quality, 2, 25);
    expect([quality.points, quality.resolution]).toEqual([5_000_000, 0.5]);
  });

  it("does not go back to a finer picture that was just too slow", () => {
    const quality = new Quality(LIMITS);
    quality.choose(5_000_000);
    periods(quality, 4, 30);
    periods(quality, 3, 16);
    expect(quality.resolution).toBe(0.5);
  });
});

describe("Quality, what asks for frames at rest", () => {
  it("stops asking after five periods that neither stepped up nor cut", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 4, 20);
    expect(quality.wantsMore).toBe(true);
    period(quality, 20);
    expect(quality.wantsMore).toBe(false);
  });

  it("starts counting again when a frame has nothing more to show", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 4, 20);
    quality.add({ interval: 20, work: 2, full: false });
    period(quality, 20);
    expect(quality.wantsMore).toBe(true);
  });

  it("does not ask when the person has chosen their number", () => {
    const quality = new Quality(LIMITS);
    quality.choose(1_000_000);
    quality.add({ interval: 16, work: 2, full: true });
    expect(quality.wantsMore).toBe(false);
  });

  it("does not ask when there is less worth showing than it draws", () => {
    const quality = new Quality(LIMITS);
    quality.aimFor(1_000_000);
    quality.add({ interval: 16, work: 2, full: true });
    expect(quality.wantsMore).toBe(false);
  });

  it("goes on counting when the person chooses the same number again", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 4, 20);
    quality.choose(null);
    period(quality, 20);
    expect(quality.wantsMore).toBe(false);
  });

  it("starts counting again when the person's number changes", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 4, 20);
    quality.choose(1_000_000);
    quality.choose(null);
    period(quality, 20);
    quality.add({ interval: 20, work: 2, full: true });
    expect(quality.wantsMore).toBe(true);
  });
});

describe("Quality, what failed", () => {
  /** Slow for two periods from 2 million points, which fails the load of 2 million for ten seconds, then smooth: the step up to 1.75 million is fair, the one after is not. */
  const failedLately = () => {
    const quality = new Quality(LIMITS);
    periods(quality, 2, 30);
    return quality;
  };

  it("lets a step up stay under 90 percent of the load that failed, and holds one that does not", () => {
    const quality = failedLately();
    periods(quality, 3, 16);
    expect(quality.points).toBe(1_750_000);
    periods(quality, 6, 16);
    expect(quality.points).toBe(1_750_000);
  });

  it("tries the failed load again after ten seconds", () => {
    const quality = failedLately();
    periods(quality, 40, 16);
    expect(quality.points).toBeGreaterThan(2_000_000);
  });

  it("does not ask for frames at rest for a step up that failed lately", () => {
    const quality = failedLately();
    periods(quality, 3, 16);
    expect(quality.wantsMore).toBe(false);
  });

  it("asks for frames at rest for a step up that failed more than ten seconds ago", () => {
    const quality = failedLately();
    periods(quality, 3, 16);
    periods(quality, 30, 16);
    quality.add({ interval: 16, work: 2, full: true });
    expect(quality.wantsMore).toBe(true);
  });

  it("waits ten seconds again when it cut twice in a row", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 4, 30);
    periods(quality, 40, 16);
    expect(quality.points).toBeGreaterThan(1_400_000);
  });

  it("waits twenty seconds when a step up failed again", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 2, 30);
    periods(quality, 3, 16);
    periods(quality, 2, 30);
    periods(quality, 40, 16);
    expect(quality.points).toBe(1_531_250);
    periods(quality, 12, 16);
    expect(quality.points).toBe(1_914_062.5);
  });

  it("waits ten seconds, not twenty, when a step up that has nothing to gain did nothing", () => {
    const quality = new Quality(LIMITS);
    quality.aimFor(2_000_000);
    periods(quality, 3, 16);
    periods(quality, 2, 30);
    periods(quality, 33, 16);
    expect(quality.points).toBe(2_000_000);
  });

  it("does not ask for frames at rest while a coarser picture's step back failed lately", () => {
    const quality = new Quality({ ...LIMITS, first: LIMITS.least });
    periods(quality, 2, 30);
    expect([quality.resolution, quality.wantsMore]).toEqual([0.7, false]);
  });

  it("asks for frames at rest for a coarser picture again after the wait", () => {
    const quality = new Quality({ ...LIMITS, first: LIMITS.least });
    periods(quality, 2, 30);
    for (let f = 0; f < 8; f++)
      quality.add({ interval: 2000, work: 2, full: true });
    expect([quality.resolution, quality.wantsMore]).toEqual([0.7, true]);
  });
});

describe("Quality, when cutting does not help", () => {
  /** Frames as slow whatever is drawn: something else slows the screen down. */
  const slowWhateverIsDrawn = (seconds: number) => {
    const quality = new Quality(LIMITS);
    const history: number[] = [];
    for (let now = 0; now < seconds * 1000;) {
      quality.add({ interval: 30, work: 2, full: true });
      now += 30;
      history[Math.floor(now / 1000)] = Math.round(quality.points);
    }
    return history;
  };

  it("gives the points back after five cuts that did not speed up the frames", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 10, 30);
    expect(quality.points).toBe(2_000_000);
  });

  it("does not cut for ten seconds after giving the points back, and cuts again at once after", () => {
    const history = slowWhateverIsDrawn(15);
    expect([history[13], history[14]]).toEqual([9_536_743, 6_675_720]);
  });

  it("does not cut for twenty seconds after giving the points back a second time", () => {
    const history = slowWhateverIsDrawn(39);
    expect([history[37], history[38]]).toEqual([10_000_000, 7_000_000]);
  });

  it("does not cut for forty seconds after giving the points back a third time", () => {
    const history = slowWhateverIsDrawn(83);
    expect([history[81], history[82]]).toEqual([10_000_000, 7_000_000]);
  });
});

describe("Quality, the cuts that were made", () => {
  it("counts the cuts again from the last slow period, not from the first one", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 2, 30);
    period(quality, 20);
    periods(quality, 10, 30);
    expect(quality.points).toBe(1_400_000);
  });

  it("does not give the picture back at a pace that is 85 percent of the slow one", () => {
    const quality = new Quality(LIMITS);
    quality.choose(5_000_000);
    periods(quality, 2, 30);
    periods(quality, 4, 25.5);
    expect([quality.points, quality.resolution]).toEqual([5_000_000, 0.5]);
  });

  it("keeps waiting after the points were given back, for what fails after that", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 10, 30);
    periods(quality, 40, 16);
    expect(quality.points).toBe(LIMITS.most);
    periods(quality, 2, 60);
    expect(quality.points).toBe(7_000_000);
    periods(quality, 6, 16);
    expect(quality.points).toBe(8_750_000);
  });

  it("asks for frames at rest right after a cut when the step up is still fair", () => {
    const quality = new Quality(LIMITS);
    periods(quality, 2, 30);
    expect(quality.wantsMore).toBe(true);
  });

  it("does not ask for frames at rest for a finer picture whose load failed lately", () => {
    const quality = new Quality({ ...LIMITS, first: LIMITS.least });
    periods(quality, 4, 30);
    expect([quality.resolution, quality.wantsMore]).toEqual([0.5, false]);
  });
});
