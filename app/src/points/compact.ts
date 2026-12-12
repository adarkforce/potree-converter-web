import { MeshoptDecoder } from "meshoptimizer/decoder";
import { MeshoptEncoder } from "meshoptimizer/encoder";
import { RECORD_BYTES } from "./decoder.js";

/** Of 0 to 3. The higher ones save 4% and take up to three times as long. */
const LEVEL = 1;
const VERSION = 1;

/**
 * Decoded points for this viewer's own storage, about as small as LAZ and read
 * back some fifty times as fast.
 */
export async function compact(
  records: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  await MeshoptEncoder.ready;
  return MeshoptEncoder.encodeVertexBufferLevel(
    records,
    records.length / RECORD_BYTES,
    RECORD_BYTES,
    LEVEL,
    VERSION,
  ) as Uint8Array<ArrayBuffer>;
}

/** `size`: the bytes of a point. Null: these are not so many points. */
export async function restore(
  bytes: Uint8Array,
  points: number,
  size = RECORD_BYTES,
): Promise<Uint8Array<ArrayBuffer> | null> {
  await MeshoptDecoder.ready;
  const records = new Uint8Array(points * size);
  try {
    MeshoptDecoder.decodeVertexBuffer(records, points, size, bytes);
    return records;
  } catch {
    return null;
  }
}
