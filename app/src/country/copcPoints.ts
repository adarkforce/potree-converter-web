import type { Frame, Triple } from "../points/frame.js";
import type { Packed } from "../points/decoder.js";
import { WrongContent } from "../net/range.js";
import { rotated } from "../net/readPart.js";
import { UsedParts } from "./usedPart.js";
import type { CopcNode } from "./copcIndex.js";
import type { CopcFile } from "./countryList.js";

/** Those points of a node that are in a box. */
type Wanted = {
  readonly node: CopcNode;
  /** In the file's whole numbers. A point at `max` is in the next box. */
  readonly min: Triple;
  readonly max: Triple;
  readonly frame: Frame;
  readonly forWebGL: boolean;
  /** Other boxes have points of this node too. */
  readonly shared: boolean;
};
export type CopcRequest =
  | (Wanted & {
      readonly id: number;
      readonly addresses: readonly string[];
      readonly recordBytes: number;
      readonly format: number;
      /** Of the node, to ask for first. */ readonly part: number;
      /** Its number in `UsedParts`. */ readonly survey: number;
    })
  | { readonly cancel: number }
  | { readonly cancelled: Int32Array };
/** `came`: all the bytes of that question's node are here, and only decoding is left. */
export type CopcResult =
  | { readonly read: number }
  | { readonly came: number }
  | {
      /** The part of its bytes that the node of this question needed. */ readonly used: number;
      readonly survey: number;
    }
  | { readonly id: number; readonly packed: Packed }
  | {
      readonly id: number;
      readonly error: string;
      /** It was a WrongContent. */ readonly wrong: boolean;
    };

/** More than are ever under way: a number is written over by the one so many later. */
const CANCELLED_KEPT = 4096;

type Waiting = {
  readonly worker: Worker;
  hasCome: (() => void) | null;
  resolve(points: Packed): void;
  reject(error: Error): void;
};

/** Workers that read nodes of COPC files. Each node is always read by the same one, which keeps the latest. */
export class CopcPoints {
  /** Started by `warm`, or when they are needed, also after a failure. */
  private readonly workers: (Worker | null)[];
  private readonly waiting = new Map<number, Waiting>();
  private last = 0;
  private readonly usedParts = new UsedParts();
  private readSoFar = 0;
  /** The numbers of what nobody waits for any more. The workers look here while they decode, which they could not with messages. Only isolated pages can share memory. */
  private readonly cancelled = globalThis.crossOriginIsolated
    ? new Int32Array(new SharedArrayBuffer(CANCELLED_KEPT * 4))
    : null;

  constructor(count: number) {
    this.workers = Array.from({ length: count }, () => null);
  }

  /** Starts the first `count` workers, which then load their module, their disk cache and the decoder before any node is asked for. */
  warm(count: number): this {
    for (let place = 0; place < Math.min(count, this.workers.length); place++)
      this.workerAt(place);
    return this;
  }

  private workerAt(place: number): Worker {
    const running = this.workers[place];
    if (running) return running;
    const worker = new Worker(new URL("./copc.worker.ts", import.meta.url), {
      type: "module",
      name: `${place} of ${this.workers.length}`,
    });
    worker.onmessage = ({ data }: MessageEvent<CopcResult>) => {
      if ("read" in data) {
        this.readSoFar += data.read;
        return;
      }
      if ("came" in data) {
        const waiting = this.waiting.get(data.came);
        waiting?.hasCome?.();
        if (waiting) waiting.hasCome = null;
        return;
      }
      if ("used" in data) {
        this.usedParts.at(data.survey)?.note(data.used);
        return;
      }
      const waiting = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if ("packed" in data) waiting?.resolve(data.packed);
      else
        waiting?.reject(
          data.wrong ? new WrongContent(data.error) : new Error(data.error),
        );
    };
    // It could not be loaded, or has crashed: it will not answer any more.
    worker.onerror = () => {
      worker.terminate();
      if (this.workers[place] === worker) this.workers[place] = null;
      for (const [id, waiting] of this.waiting) {
        if (waiting.worker !== worker) continue;
        this.waiting.delete(id);
        waiting.reject(new Error("A worker has failed."));
      }
    };
    if (this.cancelled)
      worker.postMessage({ cancelled: this.cancelled } satisfies CopcRequest);
    this.workers[place] = worker;
    return worker;
  }

  get bytesRead(): number {
    return this.readSoFar;
  }

  /** `hasCome`: called once, when the node's bytes are here, from the network or the disk. */
  read(
    { file, ...wanted }: Wanted & { readonly file: CopcFile },
    signal: AbortSignal,
    hasCome: () => void = () => {},
  ): Promise<Packed> {
    signal.throwIfAborted();
    const id = ++this.last;
    const { node } = wanted;
    // Both always the same for a node, and not in step with each other.
    const worker = this.workerAt(
      Math.floor(node.offset / 1024) % this.workers.length,
    );
    const addresses = rotated(file.addresses, node.offset);
    const used = this.usedParts.of(
      file,
      file.addresses,
      file.format,
      file.recordBytes,
    );
    return new Promise<Packed>((resolve, reject) => {
      const giveUp = () => {
        this.waiting.delete(id);
        if (this.cancelled)
          Atomics.store(this.cancelled, id % CANCELLED_KEPT, id);
        worker.postMessage({ cancel: id } satisfies CopcRequest);
        reject(signal.reason as Error);
      };
      const settled =
        <T>(then: (value: T) => void) =>
        (value: T) => {
          signal.removeEventListener("abort", giveUp);
          then(value);
        };
      this.waiting.set(id, {
        worker,
        hasCome,
        resolve: settled(resolve),
        reject: settled(reject),
      });
      signal.addEventListener("abort", giveUp, { once: true });
      worker.postMessage({
        ...wanted,
        id,
        addresses,
        recordBytes: file.recordBytes,
        format: file.format,
        part: used.partFor(),
        survey: used.survey,
      } satisfies CopcRequest);
    });
  }

  close(): void {
    for (const worker of this.workers) worker?.terminate();
    this.workers.fill(null);
    for (const { reject } of this.waiting.values())
      reject(new Error("The cloud is closed."));
    this.waiting.clear();
  }
}
