import wasmUrl from "./points.wasm?url";
import { WrongContent } from "../net/range.js";
import type { Frame, Triple } from "./frame.js";
import type { Layout } from "./attributeLayout.js";

/** Words of 32 bits a point: the place in two, the attributes in one, and the colour if there is one. */
export const WORDS = 3;
export const WORDS_WITH_COLOUR = 4;
/** x, y and z in the file's whole numbers (4 bytes each), intensity (2), return and number of returns (4 bits each), class. */
export const RECORD_BYTES = 16;
/** The points in each octant, a bit for each class, and one for each of 32 * 32 * 32 cells that has points, in Morton order. */
export const CLASSES_AT = 8;
export const CELLS_AT = 16;
export const CELL_BYTES = 4096;
/** Then how many points were outside the frame, and were put on its faces. */
export const OUTSIDE_AT = CELLS_AT + CELL_BYTES / 4;
const SUMMARY_WORDS = OUTSIDE_AT + 1;

/** For WebGL: x, y and z from the box's corner; intensity, class, return and number of returns; and the colours, if there are any. */
export type Vertices = {
  readonly places: Float32Array<ArrayBuffer>;
  readonly others: Uint16Array<ArrayBuffer>;
  readonly colours: Uint32Array<ArrayBuffer>;
};
/** The points of a node, or of a part of it, as one of the two ways of drawing reads them. */
export type Packed = {
  readonly points: number;
  readonly summary: Uint32Array<ArrayBuffer>;
} & (
  { readonly words: Uint32Array<ArrayBuffer> } | { readonly vertices: Vertices }
);

/** native/points, compiled. */
type Module = {
  readonly memory: WebAssembly.Memory;
  settings(): number;
  room(bytes: number): number;
  begin(recordBytes: number, points: number, format: number): number;
  decode(most: number): number;
  records(): number;
  take_records(): void;
  pack_records(): number;
  pack_potree(points: number, unpackedBytes: number): number;
  words(): number;
  summary(): number;
  unpack(): void;
  places(): number;
  others(): number;
  colours(): number;
  end(): void;
};

/** Where the settings are: the frame's twelve numbers come first. */
const AT = {
  coloured: 12,
  wide: 13,
  intensityFrom: 14,
  intensityScale: 15,
  columns: 16,
  min: 34,
  max: 37,
  start: 40,
  step: 43,
  count: 46,
} as const;
/** Between two looks at whether anybody still waits: a few milliseconds. */
const POINTS_AT_A_TIME = 4096;

/** One of them does one thing at a time, and is not used any more after it has crashed. */
export class Decoder {
  private settings: Float64Array<ArrayBuffer>;

  private constructor(private readonly wasm: Module) {
    this.settings = this.viewSettings();
  }

  static async load(): Promise<Decoder> {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(wasmUrl));
    return new Decoder(instance.exports as Module);
  }

  /** A COPC node of point format 6, 7 or 8, from its first byte to at least the end of the layers in use. Throws what `goOn` throws. */
  decodeCopc(
    bytes: Uint8Array,
    points: number,
    recordBytes: number,
    format: number,
    goOn: () => void,
  ): void {
    if (
      bytes.length < recordBytes + 4 ||
      new DataView(bytes.buffer, bytes.byteOffset).getUint32(
        recordBytes,
        true,
      ) !== points
    )
      throw new WrongContent(
        "A node does not have the points that the index says.",
      );
    this.put(bytes);
    let left = this.wasm.begin(recordBytes, points, format) ? points : -1;
    while (left > 0) {
      left = this.wasm.decode(POINTS_AT_A_TIME);
      goOn();
    }
    if (left < 0) throw new WrongContent("A node cannot be decoded.");
  }

  /** What the last COPC node was decoded to, RECORD_BYTES a point. */
  records(points: number): Uint8Array<ArrayBuffer> {
    return new Uint8Array(
      this.memory,
      this.wasm.records(),
      points * RECORD_BYTES,
    ).slice();
  }

  putRecords(records: Uint8Array): void {
    this.put(records);
    this.wasm.take_records();
  }

  /** Those of the decoded points that are in a box of the file's whole numbers. A point at `max` is in the next one. */
  packRecords(
    frame: Frame,
    min: Triple,
    max: Triple,
    forWebGL: boolean,
  ): Packed {
    this.writeFrame(frame);
    this.settings[AT.coloured] = 0;
    for (let axis = 0; axis < 3; axis++)
      [this.settings[AT.min + axis], this.settings[AT.max + axis]] = [
        Math.ceil(min[axis]!),
        Math.ceil(max[axis]!),
      ];
    return this.packed(this.wasm.pack_records(), WORDS, forWebGL);
  }

  /** A node of a Potree octree. */
  packPotree(
    bytes: Uint8Array,
    points: number,
    layout: Layout,
    frame: Frame,
    forWebGL: boolean,
  ): Packed {
    this.put(bytes);
    const settings = this.writeFrame(frame);
    const { from, to } = layout.intensity;
    settings[AT.coloured] = Number(layout.coloured);
    settings[AT.wide] = Number(layout.wide);
    settings[AT.intensityFrom] = from;
    settings[AT.intensityScale] = 65_535 / (to - from);
    for (let i = 0, at = AT.columns; i < layout.columns.length; i++, at += 3) {
      const [kind, before, own] = layout.columns[i]!;
      settings[at] = kind;
      settings[at + 1] = layout.compressed ? before * points : before;
      settings[at + 2] = layout.compressed ? own : layout.allBytes;
    }
    if (
      !this.wasm.pack_potree(
        points,
        layout.compressed ? layout.bytes * points : 0,
      )
    )
      throw new WrongContent("A node cannot be decoded.");
    return this.packed(
      points,
      layout.coloured ? WORDS_WITH_COLOUR : WORDS,
      forWebGL,
    );
  }

  /** Gives the memory of a large node back. */
  end(): void {
    this.wasm.end();
  }

  private get memory(): ArrayBuffer {
    return this.wasm.memory.buffer as ArrayBuffer;
  }

  private put(bytes: Uint8Array): void {
    const at = this.wasm.room(bytes.length);
    new Uint8Array(this.memory).set(bytes, at);
  }

  private viewSettings(): Float64Array<ArrayBuffer> {
    const at = this.wasm.settings();
    return new Float64Array(this.memory, at, AT.count);
  }

  private writeFrame({ numbers, start, step }: Frame): Float64Array {
    if (this.settings.length === 0) this.settings = this.viewSettings(); // the memory has grown
    this.settings.set(numbers);
    this.settings.set(start, AT.start);
    this.settings.set(step, AT.step);
    return this.settings;
  }

  private packed(points: number, wordsEach: number, forWebGL: boolean): Packed {
    const summary = new Uint32Array(
      this.memory,
      this.wasm.summary(),
      SUMMARY_WORDS,
    ).slice();
    if (!forWebGL)
      return {
        points,
        summary,
        words: new Uint32Array(
          this.memory,
          this.wasm.words(),
          points * wordsEach,
        ).slice(),
      };
    this.wasm.unpack();
    const vertices = {
      places: new Float32Array(
        this.memory,
        this.wasm.places(),
        points * 3,
      ).slice(),
      others: new Uint16Array(
        this.memory,
        this.wasm.others(),
        points * 4,
      ).slice(),
      colours: new Uint32Array(
        this.memory,
        this.wasm.colours(),
        wordsEach === WORDS_WITH_COLOUR ? points : 0,
      ).slice(),
    };
    return { points, summary, vertices };
  }
}

let current: Promise<Decoder> | null = null;
/** What is left after a crash is not used again, not even by a node that has been waiting for it. */
const crashed = new WeakSet<Decoder>();

/** Does something with this thread's decoder, which is loaded first, and again after a failure. `work` does not wait for anything. */
export async function withDecoder<T>(
  work: (decoder: Decoder) => T,
): Promise<T> {
  let decoder = await load();
  while (crashed.has(decoder)) decoder = await load();
  try {
    return work(decoder);
  } catch (error) {
    if (!(error instanceof WebAssembly.RuntimeError)) throw error;
    crashed.add(decoder);
    current = null;
    throw new WrongContent("A node cannot be decoded.", { cause: error });
  } finally {
    if (!crashed.has(decoder)) decoder.end();
  }
}

/** Fetches and compiles this thread's decoder now, before a node needs it. A failure is left for the first `withDecoder`, which loads again. */
export function warmDecoder(): void {
  void load().catch(() => {});
}

function load(): Promise<Decoder> {
  current ??= Decoder.load().catch((error: unknown) => {
    current = null;
    throw error;
  });
  return current;
}

/** What an answer can take along without copying it. */
export function buffersOf(packed: Packed): ArrayBuffer[] {
  return [
    packed.summary,
    ...("words" in packed ? [packed.words] : Object.values(packed.vertices)),
  ].map(({ buffer }) => buffer);
}
