/**
 * Answers that can come in any order, used in the order they were asked for: a
 * click on a large node can take seconds to find its exact point, and the clicks
 * after it wait for it. `onSlow(true)` when one of them has taken longer than
 * `slowMs`, and `onSlow(false)` when none is left.
 */
export class InOrder {
  private last: Promise<unknown> = Promise.resolve();
  private pending = 0;

  constructor(
    private readonly onSlow: (slow: boolean) => void,
    private readonly slowMs = 300,
  ) {}

  /** `use` gets what `answer` gives, or null when it fails, after those added before. */
  add<T>(answer: Promise<T>, use: (value: T | null) => void): Promise<void> {
    this.pending++;
    const timer = setTimeout(() => this.onSlow(true), this.slowMs);
    const done = this.last
      .then(() => answer.catch(() => null))
      .then(use)
      .finally(() => {
        clearTimeout(timer);
        if (--this.pending === 0) this.onSlow(false);
      });
    this.last = done.catch(() => undefined);
    return done;
  }
}
