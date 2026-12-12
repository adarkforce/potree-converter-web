/** For a frame while the camera moves, with time left for the page and for what else the GPU does. */
const MOVING_MS = 11;
/** At rest a picture may take longer, but the computer has to stay usable. */
const RESTING_MS = 150;
/** What a frame takes without any points: it depends on the window. */
const ALWAYS_MS = 1.5;
const FEWEST = 1e6;
/** Frames with fewer are not measured: the time without points would be most of it. Half of the fewest, as whole nodes fill the list only up to it. */
const MEASURED_FROM = FEWEST / 2;
/** The last frames, of which a slower part gives the cost of a point: a slow frame in a few, from another program or the compositor, does not move it. */
const HISTORY = 16;
/** Fewer points when a quarter of the frames say so; more only when nine tenths do. A GPU that goes from one speed to another is taken at the slower. */
const FEWER_AT = 0.75;
const MORE_AT = 0.9;
/** Between two changes, as Unreal's dynamic resolution waits: nodes would come and go, and a picture at rest would be drawn again and again. */
const CHANGE_AFTER = 8;
/** Frames in a row that took this much longer than expected: the GPU has really become slower, and less is drawn at once. */
const SLOW_IN_A_ROW = 3;
const SLOW = 1.5;
/** After fewer points, more are not tried for so many frames, twice as many each time that more did not last: as the WebGL pace, and TCP. */
const FIRST_WAIT = 60;
const LONGEST_WAIT = 3600;
/** A picture at rest has its own cost of a point, as so many times that of a moving frame: tens of millions of points cost more, or less, than a few, and the window's own work is spread over more of them. */
const REST_RATIO = { least: 0.25, most: 10 };
/** A picture at rest that took within so many times what was expected changes nothing: they are few, and each would be drawn again. */
const REST_BAND = 1.15;

/**
 * How many points the GPU can draw in the time that there is. It only shortens the list of what is drawn: what is loaded does not depend on it.
 * Simulated with GPUs that the model does not fit, in `gpuPace.test.ts`: none of them makes it go back and forth.
 * Each call is one frame that the GPU drew, never the same one twice. Moving frames make the history; pictures at rest, a few at each stop,
 * only correct how much more a point costs at rest (`restRatio`), so that a stop does not change what is drawn while moving.
 */
export class GpuPace {
  private readonly costs = new Float64Array(HISTORY);
  private readonly sorted = new Float64Array(HISTORY);
  private count = 0;
  /** Of a point, in milliseconds: as a quarter of the last frames took it at least, and as a tenth did. */
  private perPoint = 0;
  private perPointAtMost = 0;
  private slowInARow = 0;
  private sinceChange = Infinity;
  private frame = 0;
  private moreFrom = 0;
  private wait = FIRST_WAIT;
  private lastWasMore = false;
  private moving: number;
  private resting = Infinity;
  /** The cost of a point at rest, as so many times `perPoint`. */
  private restRatio = 1;

  /** `start`: the points of a moving frame before any has been measured, as careful as the device's first number. At rest, all of them until a frame says otherwise. */
  constructor(start: number) {
    this.moving = start;
  }

  /** A moving frame: the GPU took so many milliseconds for so many points. False when it had too few to say anything. */
  add(milliseconds: number, points: number): boolean {
    if (points < MEASURED_FROM) return false;
    this.frame++;
    const cost = Math.max(0, milliseconds - ALWAYS_MS) / points;
    this.costs[this.count++ % HISTORY] = cost;
    this.slowInARow =
      this.perPoint > 0 && cost > this.perPoint * SLOW
        ? this.slowInARow + 1
        : 0;
    const sudden = this.slowInARow >= SLOW_IN_A_ROW;
    if (sudden) {
      // Slower all the time: what came before says nothing about this GPU now, and faster frames have to be most of them again.
      this.costs.fill(this.leastOfLast(SLOW_IN_A_ROW));
      this.count = Math.max(this.count, HISTORY);
      this.slowInARow = 0;
    }
    this.measure();
    if (++this.sinceChange < CHANGE_AFTER && !sudden) return true;
    const moving = this.changed(this.moving, MOVING_MS);
    const resting = this.changed(this.resting, RESTING_MS / this.restRatio);
    if (moving !== this.moving || resting !== this.resting)
      this.sinceChange = 0;
    if (moving < this.moving || resting < this.resting) this.waitAfterFewer();
    else if (moving > this.moving || resting > this.resting)
      this.lastWasMore = true;
    this.moving = moving;
    this.resting = resting;
    return true;
  }

  /** A picture at rest. Until a moving frame has been measured it is all that is known of the GPU, and counts as one. */
  addAtRest(milliseconds: number, points: number): boolean {
    if (points < MEASURED_FROM) return false;
    if (this.perPoint === 0) return this.add(milliseconds, points);
    const ratio =
      Math.max(0, milliseconds - ALWAYS_MS) / points / this.perPoint;
    if (
      ratio < this.restRatio * REST_BAND &&
      ratio > this.restRatio / REST_BAND
    )
      return true;
    // Halfway, as a ratio: one picture moves it, and two or three that say the same bring it there.
    this.restRatio = Math.min(
      REST_RATIO.most,
      Math.max(REST_RATIO.least, Math.sqrt(this.restRatio * ratio)),
    );
    this.resting = this.changed(this.resting, RESTING_MS / this.restRatio);
    return true;
  }

  get points(): number {
    return this.moving;
  }

  get pointsAtRest(): number {
    return this.resting;
  }

  /** Not with each small change. */
  private changed(limit: number, milliseconds: number): number {
    const fewer = Math.max(FEWEST, milliseconds / this.perPoint);
    if (fewer < limit * 0.85) return fewer;
    if (this.frame < this.moreFrom) return limit;
    const more = Math.max(FEWEST, milliseconds / this.perPointAtMost);
    return more > limit * 1.3 ? more : limit;
  }

  private waitAfterFewer(): void {
    if (this.lastWasMore) this.wait = Math.min(LONGEST_WAIT, this.wait * 2);
    this.lastWasMore = false;
    this.moreFrom = this.frame + this.wait;
  }

  private measure(): void {
    const known = Math.min(this.count, HISTORY);
    const { sorted, costs } = this;
    for (let i = 0; i < known; i++) {
      const cost = costs[i]!;
      let j = i;
      for (; j > 0 && sorted[j - 1]! > cost; j--) sorted[j] = sorted[j - 1]!;
      sorted[j] = cost;
    }
    this.perPoint = sorted[Math.floor((known - 1) * FEWER_AT)]!;
    this.perPointAtMost = sorted[Math.floor((known - 1) * MORE_AT)]!;
  }

  private leastOfLast(frames: number): number {
    let least = Infinity;
    for (let i = 1; i <= frames; i++)
      least = Math.min(
        least,
        this.costs[(this.count - i + HISTORY * 4) % HISTORY]!,
      );
    return least;
  }
}
