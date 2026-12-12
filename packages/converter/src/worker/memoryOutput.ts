import type { ConverterModule } from "./converterModule.js";
import { lastError } from "./converterModule.js";
import type { WasmTarget } from "./messages.js";

/**
 * Small clouds are converted in the module's memory and copied to storage when
 * done: writing straight to storage proxies every read and write to another
 * thread, which doubled the indexing time of a 2.4M-point cloud on two cores.
 * The heap then grows with the cloud (1.3 GB measured at 5M points), so larger
 * ones stream to storage.
 */
const MEMORY_OUTPUT_MAX_POINTS = 5_000_000;
export const MEMORY_OUTPUT_PATH = "/output";

const COPY_BLOCK_BYTES = 16 * 1024 * 1024;

type SyncAccess = {
  truncate(size: number): void;
  write(data: Uint8Array, options: { at: number }): number;
  getSize(): number;
  flush(): void;
  close(): void;
};

export function fitsInMemory(points: number, build: WasmTarget): boolean {
  return build === "wasm32" && points <= MEMORY_OUTPUT_MAX_POINTS;
}

/**
 * The buffer the copy goes through. Allocate it BEFORE the conversion: the
 * converter grows the heap from its own threads, and this thread's HEAPU8 is
 * only sure to cover memory that existed when it was last refreshed.
 */
export function allocateCopyBuffer(module: ConverterModule): number {
  const buffer = module._malloc(COPY_BLOCK_BYTES);
  if (buffer === 0)
    throw new Error("Not enough memory to start the converter.");
  return buffer;
}

/** Copies the converter's output to `target`. Throws unless every byte of every file arrived. */
export async function copyMemoryOutput(
  module: ConverterModule,
  buffer: number,
  target: FileSystemDirectoryHandle,
): Promise<void> {
  const listing = module.cwrap("potree_list_files", "string", ["string"])(
    MEMORY_OUTPUT_PATH,
  ) as string | null;
  if (!listing)
    throw new Error(
      lastError(module) || "The converter's output could not be listed.",
    );
  if (module.HEAPU8.length < buffer + COPY_BLOCK_BYTES)
    throw new Error(
      "The copy buffer lies outside this thread's view of the heap.",
    );
  for (const { path, size } of JSON.parse(listing) as readonly {
    path: string;
    size: number;
  }[]) {
    await copyOne(module, buffer, path, size, target);
  }
}

async function copyOne(
  module: ConverterModule,
  buffer: number,
  path: string,
  size: number,
  target: FileSystemDirectoryHandle,
): Promise<void> {
  const readChunk = module.cwrap("potree_read_chunk", "number", [
    "string",
    "number",
    "number",
    "number",
  ]) as (
    path: string,
    offset: number,
    destination: number,
    length: number,
  ) => number;
  const handle = await target.getFileHandle(path, { create: true });
  const access = await (
    handle as unknown as { createSyncAccessHandle(): Promise<SyncAccess> }
  ).createSyncAccessHandle();
  try {
    access.truncate(0);
    for (let offset = 0; offset < size;) {
      const count = readChunk(
        `${MEMORY_OUTPUT_PATH}/${path}`,
        offset,
        buffer,
        Math.min(COPY_BLOCK_BYTES, size - offset),
      );
      if (count <= 0)
        throw new Error(
          lastError(module) || `${path} could not be read back from memory.`,
        );
      if (
        access.write(module.HEAPU8.subarray(buffer, buffer + count), {
          at: offset,
        }) !== count
      ) {
        throw new Error("The browser's storage is full.");
      }
      offset += count;
    }
    access.flush();
    if (access.getSize() !== size)
      throw new Error(`${path} was not saved whole.`);
  } finally {
    access.close();
  }
}
