// Runs in the page: a File that is COPIES of a LAZ file side by side, made of slices of the one on disk.
// The chunks of a LAZ file stand alone, and each starts with its first point as it is: moving that moves them all.
const POINTS_PER_CHUNK = 50_000;

/** Byte offsets in a LAS 1.4 header. */
const OFFSET_TO_POINT_DATA = 96;
const LEGACY_POINT_COUNT = 107;
const X_SCALE = 131;
const Y_SCALE = 139;
const MAX_X = 179;
const MAX_Y = 195;
const FIRST_EXTENDED_RECORD = 235;
const EXTENDED_RECORD_COUNT = 243;
const POINT_COUNT = 247;

export async function sideBySide(source, { copies, sizes, table, step }) {
  // A LAZ file's point data opens with the offset of its chunk table; the first chunk follows.
  const firstChunk =
    new DataView(
      await source
        .slice(OFFSET_TO_POINT_DATA, OFFSET_TO_POINT_DATA + 4)
        .arrayBuffer(),
    ).getUint32(0, true) + 8;
  const perRow = Math.ceil(Math.sqrt(copies));
  const header = new DataView(await source.slice(0, firstChunk).arrayBuffer());
  const bytes = sizes.reduce((sum, size) => sum + size, 0);
  header.setUint32(LEGACY_POINT_COUNT, 0, true);
  header.setBigUint64(FIRST_EXTENDED_RECORD, 0n, true);
  header.setUint32(EXTENDED_RECORD_COUNT, 0, true);
  header.setBigUint64(
    POINT_COUNT,
    BigInt(POINTS_PER_CHUNK * sizes.length * copies),
    true,
  );
  header.setFloat64(
    MAX_X,
    header.getFloat64(MAX_X, true) +
      (perRow - 1) * step * header.getFloat64(X_SCALE, true),
    true,
  );
  header.setFloat64(
    MAX_Y,
    header.getFloat64(MAX_Y, true) +
      (Math.ceil(copies / perRow) - 1) *
        step *
        header.getFloat64(Y_SCALE, true),
    true,
  );
  header.setBigInt64(firstChunk - 8, BigInt(firstChunk + bytes * copies), true);

  const starts = [];
  let at = firstChunk;
  for (const size of sizes) {
    starts.push(at);
    at += size;
  }
  const firstXY = await Promise.all(
    starts.map(
      async (start) =>
        new Int32Array(await source.slice(start, start + 8).arrayBuffer()),
    ),
  );
  const parts = [header.buffer];
  for (let copy = 0; copy < copies; copy++) {
    const moved = new Blob([
      Int32Array.from(
        firstXY.flatMap(([x, y]) => [
          x + (copy % perRow) * step,
          y + Math.floor(copy / perRow) * step,
        ]),
      ),
    ]);
    sizes.forEach((size, i) =>
      parts.push(
        moved.slice(8 * i, 8 * i + 8),
        source.slice(starts[i] + 8, starts[i] + size),
      ),
    );
  }
  return new File([...parts, table], "copies.laz");
}
