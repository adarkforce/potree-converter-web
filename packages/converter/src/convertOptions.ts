import { InvalidOptionError } from "./errors.js";
import type {
  ConversionProgress,
  OctreeEncoding,
  WasmTarget,
} from "./worker/messages.js";

export type ConvertOptions = {
  readonly onProgress?: (progress: ConversionProgress) => void;
  /** Aborting stops the converter at once; what it had written is deleted. */
  readonly signal?: AbortSignal;
  /**
   * The cloud's name, written to its metadata.json and shown in the converter's
   * messages. By default the File's name, or "cloud" for a Blob that is not a File.
   */
  readonly name?: string;
  /** Forces a WebAssembly module. By default wasm32, or wasm64 above 100M points where the browser has it. */
  readonly wasm?: WasmTarget;
  /** Streams the output to storage even for a small cloud (it takes less memory and more time). */
  readonly outOfCore?: boolean;
  /**
   * How much memory the points being sorted may take, all threads together, in
   * MB: above 0, rounded up to a whole MB. By default an eighth of the memory
   * that the browser reports, up to 2048, and 512 where it reports none. The
   * whole conversion takes about 500 MB more.
   */
  readonly memoryLimitMB?: number;
  /** How the points are stored: "brotli" by default. */
  readonly encoding?: OctreeEncoding;
  /**
   * Rounds the coordinates to a grid of this step, in the file's unit: 0.01 is a
   * centimetre where the unit is a metre. Scans measured less exactly than they
   * are written get smaller by it. By default (0), and where the file's own grid
   * is coarser, they stay as they are.
   */
  readonly coordinateStep?: number;
};

/** The options that reach the worker, checked and with their defaults. */
export type CheckedOptions = {
  readonly encoding: OctreeEncoding;
  readonly coordinateStep: number;
  readonly outOfCore: boolean;
  readonly wasm?: WasmTarget;
  readonly memoryLimitMB?: number;
};

const ENCODINGS: readonly OctreeEncoding[] = ["brotli", "meshopt", "none"];
const WASM_TARGETS: readonly WasmTarget[] = ["wasm32", "wasm64"];

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const quoted = (value: unknown) =>
  typeof value === "string" ? `"${value}"` : String(value);

/** Throws InvalidOptionError for the first option that is not valid. */
export function checkOptions(options: ConvertOptions): CheckedOptions {
  const {
    encoding = "brotli",
    coordinateStep = 0,
    outOfCore = false,
    wasm,
    memoryLimitMB,
    name,
  } = options;
  if (!ENCODINGS.includes(encoding)) {
    throw new InvalidOptionError(
      "encoding",
      `There is no encoding ${quoted(encoding)}: choose ${ENCODINGS.join(", ")}.`,
    );
  }
  if (!isFiniteNumber(coordinateStep) || coordinateStep < 0) {
    throw new InvalidOptionError(
      "coordinateStep",
      `coordinateStep has to be a number of 0 or more, not ${quoted(coordinateStep)}.`,
    );
  }
  if (typeof outOfCore !== "boolean")
    throw new InvalidOptionError(
      "outOfCore",
      `outOfCore has to be true or false, not ${quoted(outOfCore)}.`,
    );
  if (wasm !== undefined && !WASM_TARGETS.includes(wasm)) {
    throw new InvalidOptionError(
      "wasm",
      `There is no WebAssembly module ${quoted(wasm)}: choose ${WASM_TARGETS.join(" or ")}.`,
    );
  }
  if (
    memoryLimitMB !== undefined &&
    !(isFiniteNumber(memoryLimitMB) && memoryLimitMB > 0)
  ) {
    throw new InvalidOptionError(
      "memoryLimitMB",
      `memoryLimitMB has to be a number above 0, not ${quoted(memoryLimitMB)}.`,
    );
  }
  if (name !== undefined && (typeof name !== "string" || name === "")) {
    throw new InvalidOptionError(
      "name",
      `name has to be a string that is not empty, not ${quoted(name)}.`,
    );
  }
  return {
    encoding,
    coordinateStep,
    outOfCore,
    ...(wasm ? { wasm } : {}),
    ...(memoryLimitMB !== undefined
      ? { memoryLimitMB: Math.ceil(memoryLimitMB) }
      : {}),
  };
}

/** The source as a File with the name to give the cloud. A File made from a Blob shares its bytes: nothing is copied. */
export function namedSource(source: Blob, name: string | undefined): File {
  if (!(source instanceof Blob))
    throw new TypeError("convert takes a File or a Blob.");
  if (source instanceof File && (name === undefined || name === source.name))
    return source;
  return new File(
    [source],
    name ?? (source instanceof File ? source.name : "cloud"),
    { type: source.type },
  );
}
