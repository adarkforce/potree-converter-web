/**
 * The converter reads its input file in place, a small byte range at a time
 * (256 KiB at most: see native/src/potree_ooc.cpp). Each FileReaderSync call is
 * a synchronous round trip to the browser process.
 *
 * `BlockSource` stands in for the File that the converter's glue slices, and
 * `installBlockReader` replaces this worker's FileReaderSync with one that
 * serves those slices from 4 MiB blocks read once. Each of the converter's
 * threads reads a part of the file of its own, so the blocks kept have to be
 * more than the threads.
 */
export const INPUT_BLOCK_BYTES = 4 * 1024 * 1024;

type SyncReader = (blob: Blob) => ArrayBuffer;
type ReaderClass = new () => { readAsArrayBuffer(blob: Blob): ArrayBuffer };
type ReaderScope = { FileReaderSync?: unknown };

/** What `slice` returns for a block-backed input: a range, not a Blob. */
export class InputRange {
  constructor(
    readonly source: BlockSource,
    readonly start: number,
    readonly end: number,
  ) {}
}

export class BlockSource {
  /** Why the file could not be read, the first time. The converter itself only notices that it ends too early. */
  failure: unknown = null;
  private readonly blocks = new Map<number, Uint8Array>();

  constructor(
    private readonly file: Blob,
    private readonly reader: SyncReader,
    private readonly maxBlocks: number,
  ) {}

  get size(): number {
    return this.file.size;
  }

  slice(start = 0, end = this.file.size): InputRange {
    return new InputRange(
      this,
      Math.max(0, start),
      Math.min(this.file.size, end),
    );
  }

  read(start: number, end: number): ArrayBuffer {
    const length = Math.max(0, end - start);
    if (length >= INPUT_BLOCK_BYTES)
      return this.readSync(this.file.slice(start, end));
    const out = new Uint8Array(length);
    let at = start;
    while (at < end) {
      const index = Math.floor(at / INPUT_BLOCK_BYTES);
      const block = this.block(index);
      const from = at - index * INPUT_BLOCK_BYTES;
      const count = Math.min(end - at, block.length - from);
      if (count <= 0) break;
      out.set(block.subarray(from, from + count), at - start);
      at += count;
    }
    return out.buffer;
  }

  private readSync(part: Blob): ArrayBuffer {
    try {
      return this.reader(part);
    } catch (error) {
      this.failure ??= error;
      return new ArrayBuffer(0);
    }
  }

  private block(index: number): Uint8Array {
    const cached = this.blocks.get(index);
    if (cached) {
      this.blocks.delete(index); // back in as the most recently used
      this.blocks.set(index, cached);
      return cached;
    }
    const start = index * INPUT_BLOCK_BYTES;
    const block = new Uint8Array(
      this.readSync(
        this.file.slice(
          start,
          Math.min(this.file.size, start + INPUT_BLOCK_BYTES),
        ),
      ),
    );
    this.blocks.set(index, block);
    if (this.blocks.size > this.maxBlocks)
      this.blocks.delete(this.blocks.keys().next().value as number);
    return block;
  }
}

const INSTALLED = Symbol("potree-converter-web.blockReader");

/** Makes this worker's FileReaderSync serve `InputRange`s. Real Blobs go through unchanged. */
export function installBlockReader(
  scope: ReaderScope = globalThis as ReaderScope,
): void {
  const Real = scope.FileReaderSync as
    (ReaderClass & { [INSTALLED]?: true }) | undefined;
  if (!Real || Real[INSTALLED]) return;
  class BlockFileReaderSync extends Real {
    override readAsArrayBuffer(blob: Blob | InputRange): ArrayBuffer {
      return blob instanceof InputRange
        ? blob.source.read(blob.start, blob.end)
        : super.readAsArrayBuffer(blob);
    }
  }
  Object.defineProperty(BlockFileReaderSync, INSTALLED, { value: true });
  scope.FileReaderSync = BlockFileReaderSync;
}

export function syncReader(
  scope: ReaderScope = globalThis as ReaderScope,
): SyncReader {
  const Reader = scope.FileReaderSync as ReaderClass;
  return (blob) => new Reader().readAsArrayBuffer(blob);
}
