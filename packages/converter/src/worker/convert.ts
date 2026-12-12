import { readLasHeader, type LasHeader } from "../las/lasHeader.js";
import { ConverterError, UnsupportedFileError } from "../errors.js";
import { findOctree, type StoredOctree } from "../storage/catalog.js";
import {
  isEmpty,
  listFiles,
  readBytes,
  removeIfPresent,
} from "../storage/opfs.js";
import { fingerprint } from "../storage/fingerprint.js";
import {
  storageNeeded,
  storageShortage,
  type StorageShortage,
} from "../storage/budget.js";
import { checkOctree } from "../storage/octreeCheck.js";
import {
  commitStaging,
  discardStaging,
  openStaging,
  stagingPath,
  type Staging,
} from "../storage/staging.js";
import {
  allocateCopyBuffer,
  copyMemoryOutput,
  fitsInMemory,
  MEMORY_OUTPUT_PATH,
} from "./memoryOutput.js";
import { CONVERTER_MARK } from "./converterMark.js";
import type {
  ConvertRequest,
  OctreeEncoding,
  WorkerMessage,
} from "./messages.js";
import {
  chooseBuild,
  downloadModule,
  lastError,
  memoryLimit,
  mountInput,
  supportsWasm64,
  threadCount,
  type ConverterModule,
} from "./converterModule.js";
import { runConversion } from "./runConversion.js";

type Post = (message: WorkerMessage) => void;

/** A conversion that ran in memory failed: streaming to storage needs far less of it. */
export class InMemoryConversionError extends Error {}

const OPFS_MOUNT = "/opfs";
const ENCODING_IN_METADATA: Readonly<Record<OctreeEncoding, string>> = {
  brotli: "BROTLI",
  meshopt: "MESHOPT",
  none: "DEFAULT",
};

export async function convert(
  request: ConvertRequest,
  storage: FileSystemDirectoryHandle,
  post: Post,
): Promise<{ octree: StoredOctree; cached: boolean }> {
  const { file, encoding } = request;
  const log = (message: string) => post({ type: "log", message });
  const header = await reading(readLasHeader(file));
  const id = idOf(await reading(fingerprint(file)), request);
  const stored = await findOctree(storage, id, CONVERTER_MARK);
  if (stored) {
    log("Already converted: using the stored octree.");
    return { octree: stored, cached: true };
  }

  const shortage = storageShortage(
    storageNeeded(header, file.size, encoding),
    await navigator.storage.estimate(),
  );
  if (shortage)
    throw new ConverterError("not-enough-storage", shortageMessage(shortage));
  const build = request.wasm ?? chooseBuild(header.points, supportsWasm64());
  if (build === "wasm64" && !supportsWasm64()) {
    throw new ConverterError(
      "no-wasm64",
      "This browser does not have 64-bit WebAssembly. Chrome and Edge 133 or later and Firefox 134 or later have it.",
    );
  }
  const inMemory = !request.outOfCore && fitsInMemory(header.points, build);
  log(
    `${header.points.toLocaleString("en-US")} points, LAS ${header.version} format ${header.pointFormat}${header.compressed ? " (LAZ)" : ""}, ${build}.`,
  );

  const startModule = await downloadModule(request.wasmUrl, build, log);
  post({ type: "starting" });
  const staging = await openStaging(storage, id);
  try {
    const dropped = await runInto(staging, {
      request,
      startModule,
      inMemory,
      post,
      compressed: header.compressed,
    });
    post({ type: "progress", progress: { phase: "saving", progress: 0.97 } });
    const octree = await verify(staging, { id, file, header, dropped, log });
    return {
      octree: await commitStaging(storage, staging, octree),
      cached: false,
    };
  } catch (error) {
    await discardStaging(storage, staging).catch(() => {});
    if (inMemory && !(error instanceof UnsupportedFileError))
      throw new InMemoryConversionError(
        error instanceof Error ? error.message : String(error),
        { cause: error },
      );
    throw error;
  }
}

function shortageMessage({ neededBytes, freeBytes }: StorageShortage): string {
  const gigabytes = (bytes: number) => (bytes / 1e9).toFixed(1);
  return (
    `This cloud needs about ${gigabytes(neededBytes)} GB of browser storage and ${gigabytes(freeBytes)} GB are free. ` +
    "Delete converted clouds or free some disk space, then try again."
  );
}

/** The browser refuses to read a file that has changed since it was chosen. */
const cannotRead = (cause: unknown) =>
  new UnsupportedFileError(
    "file-unreadable",
    "The file has changed, or cannot be read any more. Choose it again.",
    { cause },
  );

async function reading<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    throw error instanceof DOMException ? cannotRead(error) : error;
  }
}

type Job = {
  readonly request: ConvertRequest;
  readonly startModule: () => Promise<ConverterModule>;
  readonly compressed: boolean;
  readonly inMemory: boolean;
  readonly post: Post;
};

/** Returns how many points the converter left out where more than 10,000 are packed in a box of the last level: copies of a position, and distinct positions only where the axes have very different steps. */
async function runInto(
  staging: Staging,
  { request, startModule, compressed, inMemory, post }: Job,
): Promise<number> {
  const module = await startModule();
  const copyBuffer = inMemory ? allocateCopyBuffer(module) : 0;
  const threads = threadCount(navigator.hardwareConcurrency || 4);
  const input = mountInput(module, request.file, { compressed, threads });
  const settings = JSON.stringify({
    sources: [input.path],
    outdir: inMemory
      ? MEMORY_OUTPUT_PATH
      : `${OPFS_MOUNT}/${stagingPath(staging)}`,
    ...(inMemory ? {} : { opfsMount: OPFS_MOUNT }),
    name: cloudName(request.file.name),
    encoding: ENCODING_IN_METADATA[request.encoding],
    coordinateStep: request.coordinateStep,
    threads,
    memoryLimitMB:
      request.memoryLimitMB ??
      memoryLimit((navigator as { deviceMemory?: number }).deviceMemory),
  });
  const memoryJson = module.cwrap(
    "potree_memory_json",
    "string",
    [],
  ) as () => string;
  const status = await runConversion(module, settings, {
    hasStarted: async () =>
      inMemory ? input.reads() > 0 : !(await isEmpty(staging.directory)),
    onStarted: () => post({ type: "running" }),
    onProgress: (progress) => post({ type: "progress", progress }),
    check: () => {
      const failure = input.failure();
      if (failure) throw cannotRead(failure);
    },
    activity: () => `${memoryJson()}|${input.reads()}`,
  });
  if (status !== 0) {
    const message =
      lastError(module).replaceAll(input.name, () => request.file.name) ||
      `The converter failed (status ${status}).`;
    const fileAtFault = module.cwrap(
      "potree_file_at_fault",
      "number",
      [],
    ) as () => number;
    throw fileAtFault()
      ? new UnsupportedFileError("file-rejected", message)
      : new ConverterError("conversion-failed", message);
  }
  if (inMemory) await copyMemoryOutput(module, copyBuffer, staging.directory);
  await removeIfPresent(staging.directory, "log.txt");
  return module.cwrap("potree_dropped_points", "number", [])() as number;
}

/** The file, and the options that change the octree: those made with others stay where they are. */
function idOf(
  file: string,
  {
    encoding,
    coordinateStep,
  }: Pick<ConvertRequest, "encoding" | "coordinateStep">,
): string {
  return [
    file,
    ...(encoding === "brotli" ? [] : [encoding]),
    ...(coordinateStep > 0 ? [coordinateStep] : []),
  ].join("-");
}

/** The name written to metadata.json: the file's, without its extension. */
export function cloudName(fileName: string): string {
  return fileName.replace(/\.(las|laz)$/i, "") || "cloud";
}

type Source = {
  readonly id: string;
  readonly file: File;
  readonly header: LasHeader;
  readonly dropped: number;
  readonly log: (message: string) => void;
};

/** Checks the octree about to be published, and counts its points. */
async function verify(
  staging: Staging,
  { id, file, header, dropped, log }: Source,
): Promise<StoredOctree> {
  const files = await listFiles(staging.directory);
  const size = (name: string) =>
    files.find((entry) => entry.path === name)?.size ?? 0;
  if (size("metadata.json") === 0 || size("hierarchy.bin") === 0)
    throw new Error("The converter left an incomplete octree.");
  const check = checkOctree({
    metadata: await readBytes(staging.directory, "metadata.json"),
    hierarchy: await readBytes(staging.directory, "hierarchy.bin"),
    octreeBytes: size("octree.bin"),
  });
  if (!check.ok)
    throw new Error(
      `The converter left an incomplete octree: ${check.reason}.`,
    );
  if (check.points + dropped !== header.points) {
    throw new Error(
      `The converter lost points: the file has ${header.points}, the octree ${check.points}, and ${dropped} were copies.`,
    );
  }
  log(
    dropped === 0
      ? `Octree: all ${check.points.toLocaleString("en-US")} points in ${check.nodes.toLocaleString("en-US")} nodes.`
      : `Octree: ${check.points.toLocaleString("en-US")} of ${header.points.toLocaleString("en-US")} points in ${check.nodes.toLocaleString("en-US")} nodes.`,
  );
  return {
    id,
    sourceName: file.name,
    sourceBytes: file.size,
    sourcePoints: header.points,
    points: check.points,
    files,
    createdAt: new Date().toISOString(),
    converter: CONVERTER_MARK,
  };
}
