import { afterEach, describe, expect, it, vi } from "vitest";
import { runConversion, toProgress } from "../src/worker/runConversion.js";
import type { ConverterModule } from "../src/worker/converterModule.js";

describe("toProgress", () => {
  it.each([
    [0, { phase: "counting", progress: 0 }],
    [1.5, { phase: "distributing", progress: 0.475 }],
    [3, { phase: "indexing", progress: 0.95 }],
    [-1, { phase: "counting", progress: 0 }],
    [9, { phase: "indexing", progress: 0.95 }],
  ])(
    "turns %d into %j, within the share left before saving",
    (value, expected) => {
      expect(toProgress(value)).toEqual(expected);
    },
  );
});

describe("runConversion", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const RUNNING = -1001;
  type Fake = {
    started?: number;
    /** What each poll answers; "running" once they run out. */
    polls?: number[];
    /** What each read of the progress answers; the last one once they run out. */
    progress?: number[];
    hasStarted?: () => Promise<boolean>;
    check?: () => void;
    /** The storage used at each estimate. */
    usage?: (estimate: number) => number | undefined;
  };

  /** Runs a fake converter under fake timers, and records what it tells its hooks. */
  function run({
    started = 0,
    polls = [],
    progress = [1.5],
    hasStarted = async () => true,
    check = () => {},
    usage = () => 0,
  }: Fake) {
    vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
    // A page that has been open a while: its clock is not at 0.
    vi.advanceTimersByTime(1_000_000);
    let estimates = 0;
    vi.stubGlobal("navigator", {
      storage: { estimate: async () => ({ usage: usage(estimates++) }) },
    });
    const calls: Record<string, () => number> = {
      potree_convert_start: () => started,
      potree_convert_poll: () => polls.shift() ?? RUNNING,
      potree_progress: () =>
        progress.length > 1 ? progress.shift()! : progress[0]!,
    };
    const events: unknown[] = [];
    const status = runConversion(
      { cwrap: (name: string) => calls[name] } as unknown as ConverterModule,
      "{}",
      {
        hasStarted,
        onStarted: () => events.push("started"),
        onProgress: (value) => events.push(value),
        check,
        activity: () => "",
      },
    );
    status.catch(() => {});
    return { status, events, estimates: () => estimates };
  }

  it("polls while the converter runs, then resolves with the status it ends with", async () => {
    const { status, events } = run({ polls: [RUNNING, RUNNING, 7] });
    await vi.advanceTimersByTimeAsync(300);
    expect({ status: await status, events }).toEqual({
      status: 7,
      events: ["started", toProgress(1.5)],
    });
  });

  it("tells its hooks it started when the converter ends before it was seen starting", async () => {
    const { status, events } = run({ polls: [0] });
    await vi.advanceTimersByTimeAsync(100);
    expect({ status: await status, events }).toEqual({
      status: 0,
      events: ["started"],
    });
  });

  it("throws when the converter refuses to start", async () => {
    const { status } = run({ started: 1 });
    await expect(status).rejects.toThrow("The converter could not start.");
  });

  it("stops with the error its hooks throw when there is no sense in going on", async () => {
    const { status } = run({
      check: () => {
        throw new Error("The tab is closing.");
      },
    });
    await vi.advanceTimersByTimeAsync(100);
    await expect(status).rejects.toThrow("The tab is closing.");
  });

  it("gives up when the converter has read and written nothing for a minute", async () => {
    const { status } = run({ hasStarted: async () => false });
    await vi.advanceTimersByTimeAsync(60_100);
    await expect(status).rejects.toMatchObject({
      code: "did-not-start",
      message: "The converter did not start. Reload the page and try again.",
    });
  });

  it("waits a whole minute for the converter to start", async () => {
    const polls = [...Array<number>(600).fill(RUNNING), 0];
    const { status } = run({ polls, hasStarted: async () => false });
    await vi.advanceTimersByTimeAsync(60_100);
    expect(await status).toBe(0);
  });

  it("reports the progress once for each value it takes, the first one included", async () => {
    const { events } = run({ progress: [1, 1, 2] });
    await vi.advanceTimersByTimeAsync(500);
    expect(events).toEqual(["started", toProgress(1), toProgress(2)]);
  });

  it("measures the storage used every two seconds, not at every poll", async () => {
    const { estimates } = run({ usage: (estimate) => estimate });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(estimates()).toBe(5);
  });

  it("gives up when progress, activity and storage stay the same for five minutes", async () => {
    const { status } = run({});
    await vi.advanceTimersByTimeAsync(305_000);
    await expect(status).rejects.toThrow(
      "The conversion stopped advancing for 5 minutes and was given up.",
    );
  });

  // The storage is measured first at 200 ms, then every 2 s: the one at 300.2 s is the first five minutes after it.
  it("waits five whole minutes without a change before giving up", async () => {
    const polls = [...Array<number>(3002).fill(RUNNING), 0];
    const { status } = run({ polls });
    await vi.advanceTimersByTimeAsync(300_300);
    expect(await status).toBe(0);
  });

  it("goes on for as long as the storage used grows", async () => {
    const polls = Array<number>(4000).fill(RUNNING);
    const { status } = run({ polls: [...polls, 0], usage: (n) => n * 1000 });
    await vi.advanceTimersByTimeAsync(4001 * 100);
    expect(await status).toBe(0);
  });
});
