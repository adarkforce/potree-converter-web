import type * as THREE from "three";
import {
  frameOf,
  type Frame,
  type Grid,
  type Triple,
} from "../../points/frame.js";
import { OUTSIDE_AT, type Packed } from "../../points/decoder.js";
import type { DecoderPool } from "./decoderPool.js";
import { lookAgain, nearestExact } from "../picking/exactPoint.js";
import type { NodeRecord } from "./hierarchyPiece.js";
import type { GeometryNode } from "./nodeTree.js";
import type { OctreeFiles } from "../octreeFiles.js";

const nothing = () => {};

/** A node's points, in one piece or several, all in the same frame. */
export type Loaded = {
  readonly pieces: readonly Packed[];
  readonly points: number;
  readonly frame: Frame;
};

type Parts = {
  readonly files: OctreeFiles;
  readonly decoders: Pick<DecoderPool, "decode">;
  readonly forWebGL: boolean;
  readonly grid: Grid;
  /** Of all points, and the octree's corner, in the file's coordinates. */
  readonly extent: THREE.Box3;
  readonly corner: THREE.Vector3;
};

/** Reads the points of nodes, and has them packed by workers. Nothing of it is done on the page's own thread. */
export class NodePoints {
  private readonly extent: { readonly min: Triple; readonly max: Triple };
  /** A node had points outside the metadata's bounds: the others likely have too, and use their own boxes. */
  private ownBoxes = false;

  constructor(private readonly parts: Parts) {
    const { min, max } = parts.extent;
    this.extent = { min: min.toArray(), max: max.toArray() };
  }

  /** `hasCome`: the rest is this computer's own work, and worth finishing. */
  async bring(
    { boundingBox: { min, max } }: Pick<GeometryNode, "boundingBox">,
    { place, points }: NodeRecord,
    signal: AbortSignal,
    hasCome: () => void,
  ): Promise<Loaded> {
    const { files, decoders, forWebGL, grid, corner } = this.parts;
    const box = {
      min: [min.x + corner.x, min.y + corner.y, min.z + corner.z],
      max: [max.x + corner.x, max.y + corner.y, max.z + corner.z],
    } as const;
    const frame = frameOf(box, this.ownBoxes ? box : this.extent, grid);
    if (place.size === 0n) return { pieces: [], points: 0, frame };
    if (files.points) {
      const pieces = await files.points(
        place,
        frame,
        forWebGL,
        signal,
        hasCome,
      );
      return {
        pieces,
        points: pieces.reduce((sum, piece) => sum + piece.points, 0),
        frame,
      };
    }
    const bytes = await files.read("octree.bin", place, signal);
    signal.throwIfAborted(); // a read from the browser's storage ends all the same
    hasCome();
    const packed = await decoders.decode(bytes, points, frame, signal);
    if (packed.summary[OUTSIDE_AT] === 0 || this.ownBoxes)
      return { pieces: [packed], points, frame };
    this.ownBoxes = true;
    // The metadata's bounds of all points are narrower than they are: this node is decoded again in its own box, which costs steps but loses no point.
    const own = frameOf(box, box, grid);
    return {
      pieces: [
        await decoders.decode(
          await files.read("octree.bin", place, signal),
          points,
          own,
          signal,
        ),
      ],
      points,
      frame: own,
    };
  }

  /**
   * The place in the node's source of the point drawn at `near`, as the file has it,
   * in the file's coordinates. A node wider than 2 km is drawn with steps coarser
   * than the file's (frame.ts): this decodes it again, in a worker, around that point.
   */
  async exact(
    { boundingBox: { min, max } }: Pick<GeometryNode, "boundingBox">,
    { place, points, continues }: NodeRecord,
    near: Triple,
    signal: AbortSignal,
  ): Promise<Triple | null> {
    const { files, decoders, grid } = this.parts;
    // A node that was forgotten in the meantime has only its place in hierarchy.bin.
    if (place.size === 0n || continues) return null;
    const { frame, half } = lookAgain(
      near,
      Math.max(max.x - min.x, max.y - min.y, max.z - min.z),
      grid,
    );
    const pieces = files.points
      ? await files.points(place, frame, false, signal, nothing)
      : [
          await decoders.decode(
            await files.read("octree.bin", place, signal),
            points,
            frame,
            signal,
            true,
          ),
        ];
    return nearestExact(pieces, frame, near, half, grid);
  }
}
