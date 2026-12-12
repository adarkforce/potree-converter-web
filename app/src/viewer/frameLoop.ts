/** Frames keep coming this long after the last change, so damping and node loading settle. */
const LINGER_MS = 400;
/** The page was hidden, or the computer slept: not a slow frame. */
const PAUSE_MS = 1000;

/**
 * Draws while something changes and stops when the picture is still: an idle
 * viewer uses no CPU and no GPU.
 */
export class FrameLoop {
  private nextFrame: number | null = null;
  private lastChange = 0;
  /** When the frame before this one began, if this one follows it directly. */
  private lastFrame: number | null = null;

  /**
   * `step` draws a frame and returns whether anything is still changing. It is
   * told the milliseconds since the frame before, or null after a rest.
   */
  constructor(
    private readonly step: (now: number, interval: number | null) => boolean,
  ) {}

  wake(): void {
    this.lastChange = performance.now();
    this.nextFrame ??= requestAnimationFrame(this.tick);
  }

  private readonly tick = (frame: number): void => {
    const now = performance.now();
    const interval = this.lastFrame === null ? null : frame - this.lastFrame;
    this.nextFrame = null;
    if (
      this.step(now, interval !== null && interval < PAUSE_MS ? interval : null)
    )
      this.lastChange = now;
    const goesOn = now - this.lastChange < LINGER_MS;
    this.lastFrame = goesOn ? frame : null;
    if (goesOn) this.nextFrame ??= requestAnimationFrame(this.tick);
  };
}
