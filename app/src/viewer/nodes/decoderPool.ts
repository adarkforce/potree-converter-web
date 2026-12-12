import type { Frame } from "../../points/frame.js";
import type { Packed } from "../../points/decoder.js";
import type { Layout } from "../../points/attributeLayout.js";
import type {
  DecodeResult,
  DecodeRequest,
} from "../../points/points.worker.js";
import { WrongContent } from "../../net/range.js";

/** A fixed number of workers that unpack nodes. A node waits for a free one. */
export class DecoderPool {
  private readonly free: Worker[] = [];
  private readonly busy = new Set<Worker>();
  private readonly waiting: (() => void)[] = [];
  /** How each busy worker's decode is given up when the cloud closes: a terminated worker never answers. */
  private readonly giveUp = new Map<Worker, (reason: Error) => void>();
  private closed = false;

  constructor(
    private readonly layout: Layout,
    private readonly forWebGL: boolean,
    private readonly most: number,
  ) {}

  /**
   * Starts one worker now, so that it has loaded its module and the decoder when the first node comes.
   * Only for files whose nodes these workers decode: a country's are decoded by its own (`OctreeFiles.points`).
   */
  warm(): void {
    if (
      this.most > 0 &&
      !this.closed &&
      this.free.length + this.busy.size === 0
    )
      this.free.push(this.start());
  }

  /** `words`: as WebGPU reads them, whichever way draws. */
  async decode(
    bytes: ArrayBuffer,
    points: number,
    frame: Frame,
    signal?: AbortSignal,
    words = false,
  ): Promise<Packed> {
    while (!this.closed && this.busy.size >= this.most)
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    if (this.closed) throw new Error("The cloud is closed.");
    if (signal?.aborted) {
      this.waiting.shift()?.(); // its turn goes to the next one
      throw signal.reason;
    }
    const worker = this.free.pop() ?? this.start();
    this.busy.add(worker);
    try {
      const answer = await new Promise<DecodeResult>((resolve, reject) => {
        this.giveUp.set(worker, reject);
        worker.onmessage = ({ data }: MessageEvent<DecodeResult>) =>
          resolve(data);
        worker.onerror = (event) => {
          event.preventDefault();
          worker.terminate();
          reject(
            new Error(`The points could not be decoded: ${event.message}`),
          );
        };
        worker.postMessage(
          { bytes, points, frame, words } satisfies DecodeRequest,
          [bytes],
        );
      });
      this.free.push(worker);
      if ("packed" in answer) return answer.packed;
      throw answer.wrong
        ? new WrongContent(answer.error)
        : new Error(answer.error);
    } finally {
      this.giveUp.delete(worker);
      this.busy.delete(worker);
      this.waiting.shift()?.();
    }
  }

  close(): void {
    this.closed = true;
    for (const worker of [...this.free.splice(0), ...this.busy])
      worker.terminate();
    for (const giveUp of this.giveUp.values())
      giveUp(new Error("The cloud is closed."));
    for (const next of this.waiting.splice(0)) next();
  }

  private start(): Worker {
    const worker = new Worker(
      new URL("../../points/points.worker.ts", import.meta.url),
      { type: "module", name: "points" },
    );
    // One that waits could not be loaded, or has crashed: it is not given a node. `decode` has its own, for the one it waits for.
    worker.addEventListener("error", () => {
      worker.terminate();
      const at = this.free.indexOf(worker);
      if (at >= 0) this.free.splice(at, 1);
    });
    worker.postMessage({
      layout: this.layout,
      forWebGL: this.forWebGL,
    } satisfies DecodeRequest);
    return worker;
  }
}
