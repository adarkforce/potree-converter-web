import { WrongContent, type Place } from "../net/range.js";

/** A node's record in the index: its place in the octree, and that of its points in the file. */
const RECORD_BYTES = 32;
/** Instead of a number of points: the record is on another page, with those below it. */
const ELSEWHERE = -1;

export type CopcNode = Place<number> & { readonly points: number };

/** Nodes along each axis, at the deepest level that a key can tell apart: depth 16, and the key stays below 2^53. */
const SLOTS = 65_536;
const keyOf = (depth: number, x: number, y: number, z: number) =>
  ((depth * SLOTS + x) * SLOTS + y) * SLOTS + z;

/** The index of a COPC file, as far as it has been needed. */
export class CopcIndex {
  private readonly nodes = new Map<number, CopcNode>();
  private readonly coming = new Map<number, Promise<void>>();

  constructor(
    private readonly first: Place<number>,
    private readonly read: (place: Place<number>) => Promise<ArrayBuffer>,
  ) {}

  /** The index says that this node is there. Known when the one above it has been opened. */
  has(depth: number, x: number, y: number, z: number): boolean {
    return this.nodes.has(keyOf(depth, x, y, z));
  }

  /** Reads the pages on the way to a node's record, as far as they are not known. Its children are known afterwards. */
  async open(
    depth: number,
    x: number,
    y: number,
    z: number,
  ): Promise<CopcNode | undefined> {
    let node: CopcNode | undefined;
    for (let level = 0; level <= depth; level++) {
      const up = 2 ** (depth - level);
      const key = keyOf(
        level,
        Math.floor(x / up),
        Math.floor(y / up),
        Math.floor(z / up),
      );
      node = this.nodes.get(key);
      if (!node && level > 0) return undefined;
      if (node && node.points !== ELSEWHERE) continue;
      const page =
        this.coming.get(key) ??
        this.readPage(node ?? this.first, key).finally(() =>
          this.coming.delete(key),
        );
      this.coming.set(key, page);
      await page;
      node = this.nodes.get(key);
    }
    return node;
  }

  /** What is known so far, without reading. */
  peek(depth: number, x: number, y: number, z: number): CopcNode | undefined {
    return this.nodes.get(keyOf(depth, x, y, z));
  }

  private async readPage(place: Place<number>, first: number): Promise<void> {
    const page = new DataView(await this.read(place));
    const records = new Map<number, CopcNode>();
    let deepest = 0;
    for (let at = 0; at + RECORD_BYTES <= page.byteLength; at += RECORD_BYTES) {
      const [depth, x, y, z] = [0, 4, 8, 12].map((field) =>
        page.getInt32(at + field, true),
      ) as [number, number, number, number];
      deepest = Math.max(deepest, depth);
      records.set(keyOf(depth, x, y, z), {
        offset: Number(page.getBigUint64(at + 16, true)),
        size: page.getInt32(at + 24, true),
        points: page.getInt32(at + 28, true),
      });
    }
    // Nothing else tells that the file has been replaced since the list of files was made.
    if ((records.get(first)?.points ?? ELSEWHERE) === ELSEWHERE)
      throw new WrongContent("This is not a page of the file's index.");
    if (deepest > 16)
      throw new WrongContent(
        "This file's octree has more than 16 levels, which are not read here.",
      );
    for (const [key, node] of records) this.nodes.set(key, node);
  }
}
