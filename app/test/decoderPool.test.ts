import { afterEach, describe, expect, it, vi } from "vitest";
import { DecoderPool } from "../src/viewer/nodes/decoderPool.js";
import type { Frame } from "../src/points/frame.js";
import type { Layout } from "../src/points/attributeLayout.js";

/** A worker that takes messages and never answers, as one that has been terminated. */
class SilentWorker {
  onmessage: unknown = null;
  onerror: unknown = null;
  terminated = false;
  postMessage(): void {}
  addEventListener(): void {}
  terminate(): void {
    this.terminated = true;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DecoderPool.close", () => {
  it("settles the decode in flight and the one waiting for a worker, both with the cloud closed", async () => {
    vi.stubGlobal("Worker", SilentWorker);
    const pool = new DecoderPool({} as Layout, false, 1);
    const decode = () =>
      pool.decode(new ArrayBuffer(8), 1, {} as Frame).then(
        () => "decoded",
        (error: Error) => error.message,
      );
    const inFlight = decode();
    const waiting = decode();
    await Promise.resolve();
    pool.close();
    expect(await Promise.all([inFlight, waiting])).toEqual([
      "The cloud is closed.",
      "The cloud is closed.",
    ]);
  });
});
