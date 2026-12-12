import { describe, expect, it } from "vitest";
import {
  BlockSource,
  INPUT_BLOCK_BYTES,
  InputRange,
  installBlockReader,
} from "../src/worker/inputBlocks.js";

/** A file of `size` bytes that counts what is read from it. */
function source(size: number) {
  const bytes = Uint8Array.from(
    { length: size },
    (_, i) => (i * 31 + (i >> 8)) & 255,
  );
  const reads: [number, number][] = [];
  const file = {
    size,
    slice: (start: number, end: number) => ({ start, end }),
  } as unknown as Blob;
  const readSync = (blob: Blob) => {
    const { start, end } = blob as unknown as { start: number; end: number };
    reads.push([start, end]);
    return bytes.slice(start, end).buffer;
  };
  return { bytes, reads, blocks: new BlockSource(file, readSync, 8) };
}

describe("BlockSource", () => {
  const size = INPUT_BLOCK_BYTES * 2 + 1000;

  it.each([
    ["the start", 0, 10],
    ["across two blocks", INPUT_BLOCK_BYTES - 5, INPUT_BLOCK_BYTES + 5],
    ["the last bytes", size - 7, size],
    ["more than a block", 3, INPUT_BLOCK_BYTES + 50],
    ["nothing", 40, 40],
  ])("returns the bytes of %s", (_name, start, end) => {
    const { bytes, blocks } = source(size);
    // Compared as Buffers: toEqual takes seconds over megabytes.
    const read = Buffer.from(blocks.read(start, end));
    expect(read.length).toBe(end - start);
    expect(Buffer.compare(read, bytes.subarray(start, end))).toBe(0);
  });

  it("reads a block once for many small reads", () => {
    const { reads, blocks } = source(size);
    for (let at = 0; at < 100_000; at += 1000) blocks.read(at, at + 100);
    expect(reads).toEqual([[0, INPUT_BLOCK_BYTES]]);
  });

  /** Reads one byte of each block in `order`, and returns the blocks read from the file. */
  function blocksRead(order: readonly number[]): number[] {
    const { reads, blocks } = source(INPUT_BLOCK_BYTES * 10);
    for (const block of order)
      blocks.read(block * INPUT_BLOCK_BYTES, block * INPUT_BLOCK_BYTES + 1);
    return reads.map(([start]) => start / INPUT_BLOCK_BYTES);
  }

  it("does not read again a block it still keeps", () => {
    expect(blocksRead([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9])).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
  });

  it("reads again the least recently used block once it keeps eight others", () => {
    expect(blocksRead([0, 1, 2, 3, 4, 5, 6, 7, 8, 0])).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 0,
    ]);
  });

  it("keeps a block that was used again over older ones", () => {
    expect(blocksRead([0, 1, 2, 3, 4, 5, 6, 7, 0, 8, 0])).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8,
    ]);
  });

  it("reads 4 MiB or more straight from the file, without its blocks", () => {
    const { blocks, reads } = source(size);
    blocks.read(1, 1 + INPUT_BLOCK_BYTES);
    expect(reads).toEqual([[1, 1 + INPUT_BLOCK_BYTES]]);
  });

  it("reads no block after the end of a read that stops at a block's end", () => {
    const { blocks, reads } = source(size);
    blocks.read(INPUT_BLOCK_BYTES - 10, INPUT_BLOCK_BYTES);
    expect(reads).toEqual([[0, INPUT_BLOCK_BYTES]]);
  });

  it("leaves zeros where a read goes past the end of the file", () => {
    const { bytes, blocks } = source(100);
    expect(new Uint8Array(blocks.read(95, 105))).toEqual(
      Uint8Array.from([...bytes.subarray(95), 0, 0, 0, 0, 0]),
    );
  });

  it("keeps slices inside the file", () => {
    const { blocks } = source(100);
    expect(blocks.slice(-5, 900)).toMatchObject({ start: 0, end: 100 });
  });
});

describe("installBlockReader", () => {
  class Real {
    readAsArrayBuffer(blob: unknown): ArrayBuffer {
      return blob as ArrayBuffer;
    }
  }
  const installed = () => {
    const scope = { FileReaderSync: Real as unknown };
    installBlockReader(scope);
    return scope;
  };

  it("serves an InputRange from the blocks", () => {
    const Installed = installed().FileReaderSync as typeof Real;
    const { bytes, blocks } = source(50);
    expect(
      new Uint8Array(
        new Installed().readAsArrayBuffer(new InputRange(blocks, 10, 20)),
      ),
    ).toEqual(bytes.slice(10, 20));
  });

  it("passes a real Blob to the browser's reader", () => {
    const Installed = installed().FileReaderSync as typeof Real;
    const blob = new ArrayBuffer(1);
    expect(new Installed().readAsArrayBuffer(blob)).toBe(blob);
  });

  it("installs itself only once", () => {
    const scope = installed();
    const first = scope.FileReaderSync;
    installBlockReader(scope);
    expect(scope.FileReaderSync).toBe(first);
  });
});
