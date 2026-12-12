import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Layout } from "../src/points/attributeLayout.js";
import { WrongContent } from "../src/net/range.js";
import { DecoderPool } from "../src/viewer/nodes/decoderPool.js";

afterEach(() => vi.unstubAllGlobals());

describe("the decoder of a worker", () => {
  const wasm = readFileSync(
    new URL("../src/points/points.wasm", import.meta.url),
  );

  async function freshDecoder(answers: (() => Promise<Response>)[]) {
    vi.resetModules();
    const asked = vi.fn(() => answers.shift()!());
    vi.stubGlobal("fetch", asked);
    return { asked, decoder: await import("../src/points/decoder.js") };
  }
  const served = async () =>
    new Response(wasm, { headers: { "content-type": "application/wasm" } });

  it("is fetched when warmed, before any node, and not again for the first node", async () => {
    const { asked, decoder } = await freshDecoder([served, served]);
    decoder.warmDecoder();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(await decoder.withDecoder(() => 1)).toBe(1);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("is loaded again by the first node when warming it failed", async () => {
    const { asked, decoder } = await freshDecoder([
      () => Promise.reject(new TypeError("Failed to fetch")),
      served,
    ]);
    decoder.warmDecoder();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await decoder.withDecoder(() => 2)).toBe(2);
    expect(asked).toHaveBeenCalledTimes(2);
  });
});

/** Workers that answer nothing unless told to. */
function stubWorkers() {
  const started: FakeWorker[] = [];
  class FakeWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror:
      ((event: { message: string; preventDefault(): void }) => void) | null =
      null;
    readonly posted: unknown[] = [];
    readonly transferred: unknown[] = [];
    readonly errorListeners: (() => void)[] = [];
    stopped = false;
    constructor(
      readonly url: URL,
      readonly options: unknown,
    ) {
      started.push(this);
    }
    addEventListener(type: string, listener: () => void) {
      if (type === "error") this.errorListeners.push(listener);
    }
    postMessage(message: unknown, transfer?: unknown[]) {
      this.posted.push(message);
      this.transferred.push(transfer);
    }
    terminate() {
      this.stopped = true;
    }
    fail() {
      for (const listener of this.errorListeners) listener();
      this.onerror?.({ message: "could not be loaded", preventDefault() {} });
    }
  }
  vi.stubGlobal("Worker", FakeWorker);
  return started;
}

describe("the workers that unpack a cloud's nodes", () => {
  const layout = {} as Layout;
  const frame = {
    start: [0, 0, 0],
    step: [1, 1, 1],
    numbers: new Float64Array(16),
  } as const;

  it("start none until asked, for files whose nodes other workers decode", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    expect(started).toHaveLength(0);
    const decoded = decoders.decode(new ArrayBuffer(8), 1, frame);
    await vi.waitFor(() => expect(started).toHaveLength(1));
    started[0]!.onmessage!({ data: { packed: { points: 1 } } });
    expect(await decoded).toEqual({ points: 1 });
  });

  it("warm up one, once, which the first node goes to", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    decoders.warm();
    decoders.warm();
    expect(started).toHaveLength(1);
    const decoded = decoders.decode(new ArrayBuffer(8), 1, frame);
    await vi.waitFor(() => expect(started[0]!.posted).toHaveLength(2));
    expect(started).toHaveLength(1);
    started[0]!.onmessage!({ data: { packed: { points: 1 } } });
    expect(await decoded).toEqual({ points: 1 });
  });

  it("do not give a node to the one started at once when it could not be loaded", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    decoders.warm();
    started[0]!.fail();
    expect(started[0]!.stopped).toBe(true);
    const decoded = decoders.decode(new ArrayBuffer(8), 1, frame);
    await vi.waitFor(() => expect(started).toHaveLength(2));
    expect(started[0]!.posted).toHaveLength(1);
    await vi.waitFor(() => expect(started[1]!.posted).toHaveLength(2));
    started[1]!.onmessage!({ data: { packed: { points: 1 } } });
    expect(await decoded).toEqual({ points: 1 });
  });

  const answerOf = (
    worker: { onmessage: ((e: { data: unknown }) => void) | null },
    data: unknown,
  ) => worker.onmessage!({ data });

  it("start a worker as a module named points, and tell it the layout and the renderer first", () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, true, 3);
    decoders.warm();
    expect([
      started[0]!.url.pathname.endsWith("/points/points.worker.ts"),
      started[0]!.options,
      started[0]!.posted,
    ]).toEqual([
      true,
      { type: "module", name: "points" },
      [{ layout, forWebGL: true }],
    ]);
  });

  it("start none when they may not be more than none", () => {
    const started = stubWorkers();
    new DecoderPool(layout, false, 0).warm();
    expect(started).toHaveLength(0);
  });

  it("start none when the cloud is closed", () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    decoders.close();
    decoders.warm();
    expect(started).toHaveLength(0);
  });

  it("do not warm up another when one is free and one is busy", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    const first = decoders.decode(new ArrayBuffer(8), 1, frame);
    const second = decoders.decode(new ArrayBuffer(8), 1, frame);
    await vi.waitFor(() => expect(started).toHaveLength(2));
    answerOf(started[0]!, { packed: { points: 1 } });
    await first;
    decoders.warm();
    expect(started).toHaveLength(2);
    answerOf(started[1]!, { packed: { points: 2 } });
    await second;
  });

  it("send a node with its points, its frame and the words, and hand over its bytes", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    const bytes = new ArrayBuffer(8);
    const decoded = decoders.decode(bytes, 5, frame, undefined, true);
    await vi.waitFor(() => expect(started[0]!.posted).toHaveLength(2));
    expect([started[0]!.posted[1], started[0]!.transferred[1]]).toEqual([
      { bytes, points: 5, frame, words: true },
      [bytes],
    ]);
    answerOf(started[0]!, { packed: { points: 1 } });
    await decoded;
  });

  it("send a node without the words unless they are asked for", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    const decoded = decoders.decode(new ArrayBuffer(8), 5, frame);
    await vi.waitFor(() => expect(started[0]!.posted).toHaveLength(2));
    expect(started[0]!.posted[1]).toMatchObject({ words: false });
    answerOf(started[0]!, { packed: { points: 1 } });
    await decoded;
  });

  it("give the next node to the worker that has answered", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    const first = decoders.decode(new ArrayBuffer(8), 1, frame);
    await vi.waitFor(() => expect(started).toHaveLength(1));
    answerOf(started[0]!, { packed: { points: 1 } });
    await first;
    const second = decoders.decode(new ArrayBuffer(8), 1, frame);
    await vi.waitFor(() => expect(started[0]!.posted).toHaveLength(3));
    expect(started).toHaveLength(1);
    answerOf(started[0]!, { packed: { points: 2 } });
    await second;
  });

  it("make a node wait for a worker when all of them are busy", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 1);
    const first = decoders.decode(new ArrayBuffer(8), 1, frame);
    const second = decoders.decode(new ArrayBuffer(8), 2, frame);
    await vi.waitFor(() => expect(started).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect([started.length, started[0]!.posted.length]).toEqual([1, 2]);
    answerOf(started[0]!, { packed: { points: 1 } });
    expect(await first).toEqual({ points: 1 });
    await vi.waitFor(() => expect(started[0]!.posted).toHaveLength(3));
    answerOf(started[0]!, { packed: { points: 2 } });
    expect(await second).toEqual({ points: 2 });
  });

  it("pass the turn of a node that was given up to the next one", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 1);
    const first = decoders.decode(new ArrayBuffer(8), 1, frame);
    const left = new AbortController();
    const second = decoders.decode(new ArrayBuffer(8), 2, frame, left.signal);
    const third = decoders.decode(new ArrayBuffer(8), 3, frame);
    await vi.waitFor(() => expect(started).toHaveLength(1));
    left.abort(new Error("Left."));
    answerOf(started[0]!, { packed: { points: 1 } });
    await first;
    await expect(second).rejects.toThrow("Left.");
    await vi.waitFor(() => expect(started[0]!.posted).toHaveLength(3));
    expect(started).toHaveLength(1);
    answerOf(started[0]!, { packed: { points: 3 } });
    expect(await third).toEqual({ points: 3 });
  });

  it("refuse a node once the cloud is closed, and stop its workers", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 1);
    decoders.warm();
    decoders.close();
    await expect(decoders.decode(new ArrayBuffer(8), 3, frame)).rejects.toThrow(
      "The cloud is closed.",
    );
    expect(started.map(({ stopped }) => stopped)).toEqual([true]);
  });

  it("fail a node whose worker could not decode it, and stop that worker", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    const decoded = decoders.decode(new ArrayBuffer(8), 1, frame);
    await vi.waitFor(() => expect(started[0]!.posted).toHaveLength(2));
    started[0]!.fail();
    await expect(decoded).rejects.toThrow(
      "The points could not be decoded: could not be loaded",
    );
    expect(started[0]!.stopped).toBe(true);
  });

  it("fail a node as wrong content, with the worker's own words, when the bytes are wrong", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    const wrong = decoders.decode(new ArrayBuffer(8), 1, frame);
    await vi.waitFor(() => expect(started[0]!.posted).toHaveLength(2));
    answerOf(started[0]!, { error: "Too short.", wrong: true });
    const error = await wrong.catch((e: unknown) => e);
    expect([error instanceof WrongContent, (error as Error).message]).toEqual([
      true,
      "Too short.",
    ]);
  });

  it("fail a node with the worker's own words, not as wrong content, when the bytes are not to blame", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    const broken = decoders.decode(new ArrayBuffer(8), 1, frame);
    await vi.waitFor(() => expect(started[0]!.posted).toHaveLength(2));
    answerOf(started[0]!, { error: "Out of memory.", wrong: false });
    const error = await broken.catch((e: unknown) => e);
    expect([error instanceof WrongContent, (error as Error).message]).toEqual([
      false,
      "Out of memory.",
    ]);
  });

  it("keep the workers that are well when one that is busy has failed", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 2);
    decoders.warm();
    const first = decoders.decode(new ArrayBuffer(8), 1, frame);
    const second = decoders.decode(new ArrayBuffer(8), 2, frame);
    await vi.waitFor(() => expect(started).toHaveLength(2));
    answerOf(started[0]!, { packed: { points: 1 } });
    await first;
    started[1]!.fail();
    await second.catch(() => {});
    const third = decoders.decode(new ArrayBuffer(8), 3, frame);
    await vi.waitFor(() => expect(started[0]!.posted).toHaveLength(3));
    expect(started).toHaveLength(2);
    answerOf(started[0]!, { packed: { points: 3 } });
    await third;
  });

  it("give a node up that was left before its turn, when nobody else waits", async () => {
    stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    const left = new AbortController();
    left.abort(new Error("Left."));
    await expect(
      decoders.decode(new ArrayBuffer(8), 1, frame, left.signal),
    ).rejects.toThrow("Left.");
  });

  it("keep the page from reporting the error of a worker that could not decode, and stop the worker", async () => {
    const started = stubWorkers();
    const decoders = new DecoderPool(layout, false, 3);
    const decoded = decoders.decode(new ArrayBuffer(8), 1, frame);
    await vi.waitFor(() => expect(started[0]!.posted).toHaveLength(2));
    const preventDefault = vi.fn();
    started[0]!.onerror!({ message: "Gone.", preventDefault });
    await decoded.catch(() => {});
    expect([preventDefault.mock.calls.length, started[0]!.stopped]).toEqual([
      1,
      true,
    ]);
  });
});
