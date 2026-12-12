import type { StoredOctree } from "../storage/catalog.js";
import type { ConverterErrorCode } from "../errors.js";

/** Which WebAssembly module converts: wasm32 runs in more browsers, wasm64 has no 4 GB ceiling. */
export type WasmTarget = "wasm32" | "wasm64";

/**
 * How the points of a node are stored. "brotli" and "none" are Potree 2's own.
 * "meshopt" is about as small as "brotli" and decoded many times as fast, with
 * `meshopt_decodeVertexBuffer`, but Potree and potree-core cannot read it.
 */
export type OctreeEncoding = "brotli" | "meshopt" | "none";

/**
 * What the converter is doing. "counting" and "distributing" each read the
 * whole source; "indexing" builds the octree; "saving" publishes it.
 */
export type ConversionPhase =
  "counting" | "distributing" | "indexing" | "saving";

export type ConversionProgress = {
  readonly phase: ConversionPhase;
  /** Overall, 0 to 1. The phases do not take equally long, so it is not a clock. */
  readonly progress: number;
};

export type ConvertRequest = {
  readonly file: File;
  /** Directory of the wasm files, absolute, ending in "/". */
  readonly wasmUrl: string;
  readonly wasm?: WasmTarget;
  /** Stream the output to storage even when it would fit in memory. */
  readonly outOfCore: boolean;
  readonly memoryLimitMB?: number;
  readonly encoding: OctreeEncoding;
  /** 0: the file's own. */
  readonly coordinateStep: number;
};

export type WorkerMessage =
  | { readonly type: "log"; readonly message: string }
  /** The runtime is starting: from here to "running", silence means it is stuck. */
  | { readonly type: "starting" }
  | { readonly type: "running" }
  | { readonly type: "progress"; readonly progress: ConversionProgress }
  | {
      readonly type: "done";
      readonly octree: StoredOctree;
      readonly cached: boolean;
    }
  | {
      readonly type: "error";
      readonly message: string;
      readonly code: Exclude<ConverterErrorCode, "invalid-option">;
      /** The conversion ran in memory, so streaming to storage may still work. */
      readonly retryOutOfCore: boolean;
    };
