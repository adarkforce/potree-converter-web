import {
  RECORD_BYTES,
  childCount,
  childMaskOf,
  isProxy,
  offsetOf,
  octantsOf,
  pointsOf,
  sizeOf,
} from "potree-converter-web/internal/hierarchy";
import type { Place } from "../../net/range.js";

/** A node's record in hierarchy.bin, read through the converter package, which owns the format. */
export type NodeRecord = {
  readonly points: number;
  /** In hierarchy.bin when the node `continues` in another piece, else in octree.bin. */
  readonly place: Place;
  readonly continues: boolean;
  /** Its children in the same piece, by their octant. */
  readonly children: readonly {
    readonly octant: number;
    readonly record: number;
  }[];
};

/**
 * A piece of hierarchy.bin: a node with some levels below it, breadth first.
 * It stays as it was read. As objects its nodes would take 25 times as much,
 * and most of them are never looked at.
 */
export class HierarchyPiece {
  private readonly view: DataView;
  /** Where the children of each record start. */
  private readonly firstChild: Uint32Array;

  constructor(bytes: ArrayBuffer) {
    const records = bytes.byteLength / RECORD_BYTES;
    if (!Number.isInteger(records) || records === 0)
      throw new Error("A piece of the hierarchy is incomplete.");
    this.view = new DataView(bytes);
    this.firstChild = new Uint32Array(records);
    let next = 1;
    for (let record = 0; record < records; record++) {
      this.firstChild[record] = next;
      next += childCount(childMaskOf(this.view, record));
    }
    if (next !== records)
      throw new Error(
        "A piece of the hierarchy does not describe the nodes it holds.",
      );
  }

  get bytes(): number {
    return this.view.byteLength + this.firstChild.byteLength;
  }

  read(record: number): NodeRecord {
    const first = this.firstChild[record]!;
    return {
      continues: this.continues(record),
      points: this.pointsOf(record),
      place: {
        offset: offsetOf(this.view, record),
        size: sizeOf(this.view, record),
      },
      children: octantsOf(childMaskOf(this.view, record)).map((octant, i) => ({
        octant,
        record: first + i,
      })),
    };
  }

  /** Without making an object of it: asked in every frame. */
  continues(record: number): boolean {
    return isProxy(this.view, record);
  }

  pointsOf(record: number): number {
    return pointsOf(this.view, record);
  }
}
