import { BlockSource, installBlockReader, syncReader } from "./inputBlocks.js";
import type { WasmTarget } from "./messages.js";

/** The part of the Emscripten module this library calls (native/include/potree_wasm_api.h). */
export type ConverterModule = {
  cwrap(
    name: string,
    returnType: string,
    argTypes: string[],
  ): (...args: unknown[]) => unknown;
  _malloc(bytes: number): number;
  _free(pointer: number): void;
  readonly HEAPU8: Uint8Array;
  /** Read by the module's input backend: `.get(key).slice(a, b)` through FileReaderSync. */
  potreeInputs?: { get(key: string): unknown };
};

type ModuleFactory = (options: {
  instantiateWasm: (
    imports: WebAssembly.Imports,
    receive: (
      instance: WebAssembly.Instance,
      module: WebAssembly.Module,
    ) => void,
  ) => object;
  locateFile: (name: string) => string;
  print: (message: string) => void;
  printErr: (message: string) => void;
}) => Promise<ConverterModule>;

/**
 * Both builds convert a large cloud in the same 2 GB. But a cloud with a very
 * dense spot can need more than the 4 GB that wasm32 can address.
 */
const PREFER_WASM64_ABOVE = 100_000_000;

export function chooseBuild(points: number, wasm64: boolean): WasmTarget {
  return wasm64 && points > PREFER_WASM64_ABOVE ? "wasm64" : "wasm32";
}

/** A module with one 64-bit memory and nothing else: the wasm header, then a memory section (limits flag 4). */
const MEMORY64_MODULE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 4, 0,
]);

/** Whether this browser runs wasm64 (memory64) modules. */
export function supportsWasm64(): boolean {
  try {
    return WebAssembly.validate(MEMORY64_MODULE);
  } catch {
    return false;
  }
}

/**
 * Downloads a build, and returns what starts it. Apart, because a download may
 * take as long as the connection needs, while a start that takes long is stuck.
 */
export async function downloadModule(
  wasmUrl: string,
  build: WasmTarget,
  log: (message: string) => void,
): Promise<() => Promise<ConverterModule>> {
  const url = `${wasmUrl}${build === "wasm64" ? "potree_converter64" : "potree_converter"}`;
  try {
    const [{ default: factory }, wasm] = await Promise.all([
      import(
        /* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ `${url}.js`
      ) as Promise<{ default: ModuleFactory }>,
      compile(`${url}.wasm`),
    ]);
    return () =>
      new Promise((resolve, reject) => {
        factory({
          instantiateWasm: (imports, receive) => {
            WebAssembly.instantiate(wasm, imports).then(
              (instance) => receive(instance, wasm),
              reject,
            );
            return {};
          },
          locateFile: (name) => `${wasmUrl}${name}`,
          print: log,
          printErr: (message) => log(`stderr: ${message}`),
        }).then(resolve, reject);
      });
  } catch (cause) {
    throw new Error(
      `Could not load the converter from ${url}.js and .wasm. Check the connection and the wasmUrl option.`,
      { cause },
    );
  }
}

/** Compiles while it downloads, where the server says that the file is WebAssembly. */
async function compile(url: string): Promise<WebAssembly.Module> {
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(`${response.status} ${response.statusText}`);
  const isWasm = (response.headers.get("Content-Type") ?? "").startsWith(
    "application/wasm",
  );
  return isWasm
    ? WebAssembly.compileStreaming(response)
    : WebAssembly.compile(await response.arrayBuffer());
}

/**
 * Worker threads for the converter: all cores but one, within the module's pool
 * of pthreads (3 per core, 8 to 32). Each phase joins its threads before the
 * next starts, so at most the workers and three more are alive (the conversion,
 * the chunk writer, the OPFS proxy); one is left spare. On 12 cores 11 threads
 * took Midtown from 18.2 to 17.1 s in Chrome (6+6 runs alternated, 2026-12-06).
 */
export function threadCount(cores: number): number {
  const pool = Math.min(32, Math.max(8, 3 * cores));
  return Math.max(1, Math.min(cores - 1, pool - 4));
}

/**
 * How much the converter may hold of the octree it is building, in MB: an
 * eighth of the device's memory, up to 2 GB. Only Chromium tells it: elsewhere
 * it could be a phone.
 */
export function memoryLimit(deviceGigabytes = 4): number {
  return Math.min(2048, Math.max(256, deviceGigabytes * 128));
}

export type MountedInput = {
  readonly path: string;
  /** The name that the converter's messages give to the file. */
  readonly name: string;
  /** Reads the converter made so far. */
  reads(): number;
  /** Why the file could not be read, or null. What the converter made of it is worth nothing then. */
  failure(): unknown;
};

/**
 * Exposes `file` to the converter as a read-only file without copying it: the
 * module's input backend reads byte ranges of it on this worker's thread.
 * The name is ours, because the converter goes by the extension.
 */
export function mountInput(
  module: ConverterModule,
  file: File,
  {
    compressed,
    threads,
  }: { readonly compressed: boolean; readonly threads: number },
): MountedInput {
  installBlockReader();
  const name = compressed ? "source.laz" : "source.las";
  const source = new BlockSource(file, syncReader(), 2 * threads + 2);
  let reads = 0;
  module.potreeInputs = {
    get(key) {
      reads++;
      return key === name ? source : undefined;
    },
  };
  const mount = module.cwrap("potree_input_mount", "number", ["string"]);
  const add = module.cwrap("potree_input_add", "number", [
    "string",
    "string",
    "number",
  ]);
  const path = `/input/${name}`;
  if (mount("/input") !== 0 || add(path, name, file.size) !== 0)
    throw new Error("The converter could not open the file.");
  return { path, name, reads: () => reads, failure: () => source.failure };
}

export function lastError(module: ConverterModule): string {
  return String(module.cwrap("potree_last_error", "string", [])() ?? "");
}
