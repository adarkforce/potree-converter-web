import type { Limits } from "./device.js";

/** Of one frame. */
export type FrameTiming = {
  /** Milliseconds since the one before, which was drawn too. */
  readonly interval: number;
  /** Milliseconds of the page's own work. */
  readonly work: number;
  /** The view has more points to show than it may. */
  readonly full: boolean;
  /** The camera is still: the same picture is drawn again, so one smooth period says enough, and the step up can be bigger. */
  readonly still?: boolean;
};

type Level = { readonly points: number; readonly resolution: number };

/** Two screen refreshes at 60 or 75 Hz, three at 120: the next slower pace after a smooth one. */
const SLOW_MS = 24;
const SMOOTH_MS = 18;
/** No more work than this, or the next step up would not fit. */
const WORK_MS = 10;
/** Of a period's frames, the part whose time it is judged by: one slow frame in four is let pass. */
const JUDGED_PART = 0.75;
const MIN_FRAMES = 8;
const MIN_SPAN_MS = 400;
/** Periods in a row: one slow one can be a burst of arriving nodes or another program. */
const SLOW_PERIODS = 2;
const SMOOTH_PERIODS = 3;
const FEWER = 0.7;
const MORE = 1.25;
/** At rest: from the careful first number to a fast device's most in a few steps, not in ten seconds. */
const MORE_AT_REST = 2;
const RESOLUTIONS = [1, 0.7, 0.5];
/** With a third of the load and no faster, it is not this that slows the screen down: many phones save power at 30 Hz. */
const FAIR_TRIAL = 1 / 3;
const REMEMBERED_MS = 10_000;
/** Periods with no step up before a trial at rest gives up: the pace sits between smooth and slow. */
const TRIAL_PERIODS = SMOOTH_PERIODS + 2;
const LONGEST_MS = 300_000;
/** The load at which a level last failed, until when it is not tried again, and how long that wait was. */
type Failure = {
  readonly load: number;
  readonly until: number;
  readonly wait: number;
};
const NOTHING_FAILED: Failure = {
  load: Infinity,
  until: 0,
  wait: REMEMBERED_MS,
};

const loadOf = ({ points, resolution }: Level) => points * resolution ** 2;

/**
 * Finds how much this device can draw smoothly, from the time between frames.
 * The screen shows frames only at its own pace, so that time says when it is too
 * much and not how much is left: more is tried in small steps, and what has
 * failed is not tried again for a while, longer each time.
 */
export class Quality {
  private level: Level;
  private chosen: number | null = null;
  private enough = Infinity;
  private frames: FrameTiming[] = [];
  private slowPeriods = 0;
  private smoothPeriods = 0;
  private now = 0;
  private failed: Failure = NOTHING_FAILED;
  /** Since the last cut. */
  private raised = false;
  private lastFull = false;
  private periodsSinceRaise = 0;
  /** Where the points and the pace were when they began to be cut. */
  private cutFrom: { readonly level: Level; readonly pace: number } | null =
    null;
  /** The pace that less to draw does not change. */
  private outside = { pace: 0, until: 0, wait: REMEMBERED_MS };

  constructor(private limits: Limits["points"]) {
    this.level = { points: limits.first, resolution: 1 };
  }

  get points(): number {
    return this.chosen ?? this.level.points;
  }

  /** Of the picture while the camera moves, as a part of the full one. */
  get resolution(): number {
    return this.level.resolution;
  }

  /** The person's own number of points, or null to leave it to the device. */
  choose(points: number | null): void {
    if (points === this.chosen) return;
    this.chosen = points;
    this.level = { ...this.level, resolution: 1 };
    this.startOver();
  }

  /** The most that is of use, however many the device can draw. */
  aimFor(enough: number): void {
    this.enough = enough;
    this.level = { ...this.level, points: Math.min(this.level.points, enough) };
  }

  limit(limits: Limits["points"]): void {
    this.limits = limits;
    this.level = {
      points: Math.min(this.level.points, limits.first),
      resolution: 1,
    };
    this.chosen = this.chosen && Math.min(this.chosen, limits.most);
    this.startOver();
  }

  /**
   * The view has more to show than it may, and a step up has neither failed lately nor stalled:
   * frames are worth drawing at rest to find out, or the picture stays at the careful first number until the person moves.
   */
  get wantsMore(): boolean {
    if (
      this.chosen !== null ||
      !this.lastFull ||
      this.periodsSinceRaise >= TRIAL_PERIODS
    )
      return false;
    const { points, resolution } = this.level;
    const higher =
      resolution < 1
        ? points
        : Math.min(this.limits.most, this.enough, points * MORE);
    if (resolution === 1 && higher <= points) return false;
    return !(
      this.now < this.failed.until &&
      higher * (resolution < 1 ? 1 : resolution ** 2) > this.failed.load * 0.9
    );
  }

  /** Called for frames that follow each other. */
  add(frame: FrameTiming): void {
    this.lastFull = frame.full;
    // Counted only while the view is full: a step up is not tried when there is nothing more to show.
    if (!frame.full) this.periodsSinceRaise = 0;
    this.frames.push(frame);
    this.now += frame.interval;
    const span = this.frames.reduce((sum, { interval }) => sum + interval, 0);
    if (this.frames.length < MIN_FRAMES || span < MIN_SPAN_MS) return;
    const { frames } = this;
    this.frames = [];
    this.periodsSinceRaise += 1;
    this.judge(
      quantile(
        frames.map(({ interval }) => interval),
        JUDGED_PART,
      ),
      frames,
      frames.every(({ still }) => still === true),
    );
  }

  private judge(
    pace: number,
    frames: readonly FrameTiming[],
    still: boolean,
  ): void {
    const outside = this.now < this.outside.until ? this.outside.pace : 0;
    const slow = pace > Math.max(SLOW_MS, outside * 1.3);
    const smooth =
      pace <= Math.max(SMOOTH_MS, outside * 1.1) &&
      quantile(
        frames.map(({ work }) => work),
        JUDGED_PART,
      ) <= WORK_MS;
    this.slowPeriods = slow ? this.slowPeriods + 1 : 0;
    this.smoothPeriods = smooth ? this.smoothPeriods + 1 : 0;
    if (!slow) this.cutFrom = null;
    if (this.slowPeriods >= SLOW_PERIODS) this.cut(pace);
    else if (this.smoothPeriods >= (still ? 1 : SMOOTH_PERIODS))
      this.raise(
        frames.every(({ full }) => full),
        still,
      );
  }

  private cut(pace: number): void {
    this.slowPeriods = 0;
    this.cutFrom ??= { level: this.level, pace };
    const { level: before, pace: paceBefore } = this.cutFrom;
    const triedEnough =
      loadOf(this.level) <= loadOf(before) * FAIR_TRIAL || !this.lower();
    if (triedEnough && pace > paceBefore * 0.85) {
      this.level = before;
      this.cutFrom = null;
      this.failed = { ...this.failed, load: Infinity };
      this.outside = {
        pace,
        until: this.now + this.outside.wait,
        wait: Math.min(LONGEST_MS, this.outside.wait * 2),
      };
      return;
    }
    const lower = this.lower();
    if (!lower) return;
    const wait = Math.min(
      LONGEST_MS,
      this.raised ? this.failed.wait * 2 : this.failed.wait,
    );
    this.failed = { load: loadOf(this.level), until: this.now + wait, wait };
    this.raised = false;
    this.level = lower;
  }

  /** The points go first. Only then is the picture drawn coarser. */
  private lower(): Level | null {
    const { points, resolution } = this.level;
    if (this.chosen === null && points > this.limits.least)
      return {
        points: Math.max(this.limits.least, points * FEWER),
        resolution,
      };
    const coarser = RESOLUTIONS[RESOLUTIONS.indexOf(resolution) + 1];
    return coarser ? { points, resolution: coarser } : null;
  }

  private raise(full: boolean, still: boolean): void {
    this.smoothPeriods = 0;
    const { points, resolution } = this.level;
    const finer = RESOLUTIONS[RESOLUTIONS.indexOf(resolution) - 1];
    const higher = finer
      ? { points, resolution: finer }
      : {
          points: Math.min(
            this.limits.most,
            this.enough,
            points * (still ? MORE_AT_REST : MORE),
          ),
          resolution,
        };
    // More points than the view has to show would say nothing about whether they can be drawn.
    if (!finer && (this.chosen !== null || !full || higher.points <= points))
      return;
    if (this.now < this.failed.until && loadOf(higher) > this.failed.load * 0.9)
      return;
    this.level = higher;
    this.raised = true;
    this.periodsSinceRaise = 0;
  }

  private startOver(): void {
    this.frames = [];
    this.periodsSinceRaise = 0;
    this.slowPeriods = 0;
    this.smoothPeriods = 0;
    this.cutFrom = null;
    this.failed = NOTHING_FAILED;
  }
}

/** The value that this part of `values` is at or below. */
function quantile(values: readonly number[], part: number): number {
  return values.toSorted((a, b) => a - b)[
    Math.floor(part * (values.length - 1))
  ]!;
}
