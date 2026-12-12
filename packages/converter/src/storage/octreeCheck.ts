/**
 * Whether a converted octree is whole, found by walking it as a viewer does.
 * Run on every conversion before it is published: a full disk or a lost write
 * would otherwise show up later, as holes in the cloud.
 *
 * hierarchy.bin is split in chunks (the record layout is in ../hierarchy.ts):
 * the first is `firstChunkSize` bytes long, and each proxy record points to the
 * chunk that holds its subtree. Chunks that no proxy points to are left over by
 * the converter and are never read.
 */
import {
  RECORD_BYTES,
  childCount,
  childMaskOf,
  isProxy,
  offsetOf,
  pointsOf,
  sizeOf,
} from "../hierarchy.js";

export type OctreeFiles = {
  readonly metadata: Uint8Array;
  readonly hierarchy: Uint8Array;
  readonly octreeBytes: number;
};

export type OctreeCheck =
  | { readonly ok: true; readonly points: number; readonly nodes: number }
  | { readonly ok: false; readonly reason: string };

type Chunk = { readonly offset: number; readonly size: number };
type ChunkWalk = {
  readonly points: number;
  readonly nodes: number;
  readonly proxies: readonly Chunk[];
};

class BrokenOctree extends Error {}

export function checkOctree(files: OctreeFiles): OctreeCheck {
  try {
    return { ok: true, ...walk(files, firstChunk(files.metadata)) };
  } catch (error) {
    if (error instanceof BrokenOctree)
      return { ok: false, reason: error.message };
    throw error;
  }
}

function firstChunk(metadata: Uint8Array): Chunk {
  let size: unknown;
  try {
    size = (
      JSON.parse(new TextDecoder().decode(metadata)) as {
        hierarchy?: { firstChunkSize?: unknown };
      }
    ).hierarchy?.firstChunkSize;
  } catch {
    throw new BrokenOctree("metadata.json does not parse");
  }
  if (typeof size !== "number")
    throw new BrokenOctree("metadata.json does not describe the hierarchy");
  return { offset: 0, size };
}

function walk(files: OctreeFiles, first: Chunk): Omit<ChunkWalk, "proxies"> {
  const pending: Chunk[] = [first];
  const seen = new Set<number>([first.offset]);
  let points = 0;
  let nodes = 0;
  for (let chunk = pending.pop(); chunk; chunk = pending.pop()) {
    const found = walkChunk(files, chunk);
    points += found.points;
    nodes += found.nodes;
    for (const proxy of found.proxies) {
      if (seen.has(proxy.offset))
        throw new BrokenOctree("two nodes share one part of hierarchy.bin");
      seen.add(proxy.offset);
      pending.push(proxy);
    }
  }
  if (points === 0) throw new BrokenOctree("the octree holds no points");
  return { points, nodes };
}

function walkChunk(
  { hierarchy, octreeBytes }: OctreeFiles,
  { offset, size }: Chunk,
): ChunkWalk {
  if (
    size <= 0 ||
    size % RECORD_BYTES !== 0 ||
    offset + size > hierarchy.byteLength
  ) {
    throw new BrokenOctree("hierarchy.bin is cut short");
  }
  const view = new DataView(
    hierarchy.buffer,
    hierarchy.byteOffset + offset,
    size,
  );
  const records = size / RECORD_BYTES;
  const proxies: Chunk[] = [];
  let expected = 1; // the chunk's own root; each child mask adds to it
  let points = 0;
  for (let i = 0; i < records; i++) {
    const target: Chunk = {
      offset: Number(offsetOf(view, i)),
      size: Number(sizeOf(view, i)),
    };
    if (isProxy(view, i)) {
      proxies.push(target);
      continue;
    }
    if (target.offset + target.size > octreeBytes)
      throw new BrokenOctree("octree.bin is cut short");
    expected += childCount(childMaskOf(view, i));
    // Some inner nodes announce points but hold no bytes: viewers show none.
    if (target.size > 0) points += pointsOf(view, i);
  }
  if (expected !== records)
    throw new BrokenOctree("hierarchy.bin does not match its own tree");
  return { points, nodes: records - proxies.length, proxies };
}
