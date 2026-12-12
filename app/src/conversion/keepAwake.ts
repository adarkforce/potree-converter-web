/**
 * Keeps the screen on while something long is running: a computer that goes to
 * sleep halfway stops the conversion. Browsers drop the lock when the tab is
 * hidden, so it is asked for again when the tab comes back.
 */
export class KeepAwake {
  private wanted = false;
  private lock: Promise<WakeLockSentinel | null> | null = null;

  constructor() {
    document.addEventListener("visibilitychange", () => {
      if (this.wanted && document.visibilityState === "visible") this.acquire();
    });
  }

  set(wanted: boolean): void {
    if (wanted === this.wanted) return;
    this.wanted = wanted;
    if (wanted) this.acquire();
    else this.release();
  }

  private acquire(): void {
    this.release();
    // Refused on low battery, for instance: the conversion goes on without it.
    this.lock =
      "wakeLock" in navigator
        ? navigator.wakeLock.request("screen").catch(() => null)
        : null;
  }

  private release(): void {
    void this.lock?.then((lock) => lock?.release());
    this.lock = null;
  }
}
