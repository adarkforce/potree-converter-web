/**
 * The records of hierarchy.bin, the one place that knows their layout. Each is 22
 * bytes, little endian: type u8 (2 for a proxy), child mask u8, point count u32,
 * byte offset u64, byte size u64. A proxy's offset and size are those of another
 * chunk of hierarchy.bin, which begins with the node itself; any other node's are
 * those of its points in octree.bin. Within a chunk the nodes follow each other
 * breadth first, each followed by its children where its mask says it has them.
 *
 * Read in place from a view: viewers ask in every frame, and as objects the
 * records would take far more memory.
 */
export const RECORD_BYTES = 22;
/** A record's type when its node continues in another chunk. */
export const PROXY = 2;

export type RecordFields = {
  readonly type: number;
  readonly mask: number;
  readonly points: number;
  readonly offset: bigint;
  readonly size: bigint;
};

const at = (record: number) => record * RECORD_BYTES;

export const isProxy = (view: DataView, record: number): boolean =>
  view.getUint8(at(record)) === PROXY;

/** Of the children in the same chunk. A proxy has none there: they are in its own chunk. */
export const childMaskOf = (view: DataView, record: number): number =>
  isProxy(view, record) ? 0 : view.getUint8(at(record) + 1);

export const pointsOf = (view: DataView, record: number): number =>
  view.getUint32(at(record) + 2, true);

export const offsetOf = (view: DataView, record: number): bigint =>
  view.getBigUint64(at(record) + 6, true);

export const sizeOf = (view: DataView, record: number): bigint =>
  view.getBigUint64(at(record) + 14, true);

export function writeRecord(
  view: DataView,
  record: number,
  fields: RecordFields,
): void {
  const start = at(record);
  view.setUint8(start, fields.type);
  view.setUint8(start + 1, fields.mask);
  view.setUint32(start + 2, fields.points, true);
  view.setBigUint64(start + 6, fields.offset, true);
  view.setBigUint64(start + 14, fields.size, true);
}

/** How many children a mask has. */
export function childCount(mask: number): number {
  let count = 0;
  for (let rest = mask; rest !== 0; rest &= rest - 1) count++;
  return count;
}

/** The octants whose bits are set, in order. */
export function octantsOf(mask: number): number[] {
  return [0, 1, 2, 3, 4, 5, 6, 7].filter((octant) => mask & (1 << octant));
}

/** Which half of its parent's box an octant is on, along x, y and z: 0 for the lower half, 1 for the upper. Bit 2 of the octant is x, bit 1 is y, bit 0 is z. */
export function octantOffset(
  octant: number,
): readonly [x: number, y: number, z: number] {
  return [(octant >> 2) & 1, (octant >> 1) & 1, octant & 1];
}
