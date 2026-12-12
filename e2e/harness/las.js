// Reads LAS records into comparable rows, and makes LAS files of any size.

/** Byte offsets of the fields of a LAS header that these files read or write. */
const VERSION_MAJOR = 24;
const VERSION_MINOR = 25;
const HEADER_SIZE = 94;
const POINT_DATA_AT = 96;
const RECORD_COUNT = 100;
const POINT_FORMAT = 104;
const RECORD_LENGTH = 105;
const LEGACY_POINT_COUNT = 107;
const LEGACY_POINTS_BY_RETURN = 111;
const SCALE = 131;
const OFFSET = 155;
const MAX_X = 179;
const MIN_X = 187;
const POINT_COUNT = 247;
const LAS_1_2_HEADER_SIZE = 227;
const LAS_1_3_HEADER_SIZE = 235;

const FORMATS = {
  0: { length: 20 },
  1: { length: 28, gps: 20 },
  2: { length: 26, rgb: 20 },
  3: { length: 34, gps: 20, rgb: 28 },
  4: { length: 57, gps: 20 },
  5: { length: 63, gps: 20, rgb: 28 },
  6: { length: 30, gps: 22 },
  7: { length: 36, gps: 22, rgb: 30 },
  8: { length: 38, gps: 22, rgb: 30, nir: 36 },
};

/** One string per point with every attribute the octree should keep, sorted. */
export function lasRows(buffer) {
  const view = new DataView(buffer);
  const format = view.getUint8(POINT_FORMAT) & 0x3f;
  const layout = FORMATS[format];
  const start = view.getUint32(POINT_DATA_AT, true);
  const length = view.getUint16(RECORD_LENGTH, true);
  const points =
    format >= 6
      ? Number(view.getBigUint64(POINT_COUNT, true))
      : view.getUint32(LEGACY_POINT_COUNT, true);
  const extended = format >= 6;
  const rows = [];
  for (let i = 0, at = start; i < points; i++, at += length) {
    const returns = view.getUint8(at + 14);
    const row = [
      view.getInt32(at, true),
      view.getInt32(at + 4, true),
      view.getInt32(at + 8, true),
      view.getUint16(at + 12, true),
      extended ? returns & 15 : returns & 7,
      extended ? returns >> 4 : (returns >> 3) & 7,
      extended ? view.getUint8(at + 16) : view.getUint8(at + 15) & 31,
      // The flags as LAS 1.4 keeps them in one byte, every bit: in formats 0 to 5 synthetic, key-point and
      // withheld are the top bits of the classification, and scan direction and edge those of the returns.
      extended
        ? view.getUint8(at + 15)
        : (view.getUint8(at + 15) >> 5) | (returns & 0xc0),
      ...(extended ? [view.getInt16(at + 18, true)] : [view.getInt8(at + 16)]),
      view.getUint8(at + 17),
      view.getUint16(at + (extended ? 20 : 18), true),
    ];
    if (layout.gps) row.push(view.getFloat64(at + layout.gps, true));
    if (layout.rgb)
      for (const channel of [0, 2, 4])
        row.push(view.getUint16(at + layout.rgb + channel, true));
    if (layout.nir) row.push(view.getUint16(at + layout.nir, true));
    if (length >= layout.length + 4)
      row.push(view.getFloat32(at + layout.length, true));
    rows.push(row.join());
  }
  return rows.sort();
}

export function lasGrid(buffer) {
  const view = new DataView(buffer);
  const three = (at) =>
    [0, 8, 16].map((axis) => view.getFloat64(at + axis, true));
  return { scale: three(SCALE), offset: three(OFFSET) };
}

/** mulberry32: the same points for the same seed. */
function random(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A LAS 1.2 file, point format 3, with random points in a box. `box` shrinks the
 * box its header announces. `corner` puts the first points in one corner of it,
 * so that one octree node holds exactly that many.
 */
export function makeLas({
  points,
  seed = 1,
  size = [80, 60, 12],
  box = 0,
  corner = 0,
}) {
  const { length } = FORMATS[3];
  const buffer = new ArrayBuffer(LAS_1_2_HEADER_SIZE + points * length);
  const view = new DataView(buffer);
  const next = random(seed);
  const scale = 0.001;
  const offset = [500000, 4500000, 100];
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0, at = LAS_1_2_HEADER_SIZE; i < points; i++, at += length) {
    for (let axis = 0; axis < 3; axis++) {
      // With a corner: its points in the low tenth, the others in the high tenth.
      const span =
        corner === 0 ? next() : i < corner ? next() / 10 : 0.9 + next() / 10;
      const value = Math.round((span * size[axis]) / scale);
      view.setInt32(at + 4 * axis, value, true);
      low[axis] = Math.min(low[axis], value * scale + offset[axis]);
      high[axis] = Math.max(high[axis], value * scale + offset[axis]);
    }
    view.setUint16(at + 12, next() * 65536, true);
    view.setUint8(at + 14, 1 | (1 << 3));
    view.setUint8(at + 15, next() * 20);
    view.setUint8(at + 17, next() * 256);
    view.setUint16(at + 18, next() * 65536, true);
    view.setFloat64(at + 20, i + next(), true);
    for (const channel of [28, 30, 32])
      view.setUint16(at + channel, next() * 65536, true);
  }
  const bounds = low.map((value, axis) => [value + box, high[axis] - box]);
  writeHeader(view, { format: 3, length, points, scale, offset, bounds });
  return buffer;
}

function writeHeader(view, { format, length, points, scale, offset, bounds }) {
  for (const [i, code] of [..."LASF"].entries())
    view.setUint8(i, code.charCodeAt(0));
  view.setUint8(VERSION_MAJOR, 1);
  view.setUint8(VERSION_MINOR, 2);
  view.setUint16(HEADER_SIZE, LAS_1_2_HEADER_SIZE, true);
  view.setUint32(POINT_DATA_AT, LAS_1_2_HEADER_SIZE, true);
  view.setUint8(POINT_FORMAT, format);
  view.setUint16(RECORD_LENGTH, length, true);
  view.setUint32(LEGACY_POINT_COUNT, points, true);
  view.setUint32(LEGACY_POINTS_BY_RETURN, points, true);
  for (let axis = 0; axis < 3; axis++) {
    view.setFloat64(
      SCALE + 8 * axis,
      Array.isArray(scale) ? scale[axis] : scale,
      true,
    );
    view.setFloat64(OFFSET + 8 * axis, offset[axis], true);
    view.setFloat64(MAX_X + 16 * axis, bounds[axis][1], true);
    view.setFloat64(MIN_X + 16 * axis, bounds[axis][0], true);
  }
}

/** A LAS 1.2 file, point format 2, from [x, y, z, r, g, b] points (8-bit colours). `scale` is one step or three. */
export function lasFromPoints(
  points,
  offset = [500000, 4500000, 100],
  scale = 0.001,
) {
  const { length } = FORMATS[2];
  const buffer = new ArrayBuffer(LAS_1_2_HEADER_SIZE + points.length * length);
  const view = new DataView(buffer);
  const steps = [0, 1, 2].map((axis) =>
    Array.isArray(scale) ? scale[axis] : scale,
  );
  points.forEach((point, i) => {
    const at = LAS_1_2_HEADER_SIZE + i * length;
    for (let axis = 0; axis < 3; axis++) {
      view.setInt32(at + 4 * axis, Math.round(point[axis] / steps[axis]), true);
      view.setUint16(at + 20 + 2 * axis, point[3 + axis] * 257, true);
    }
    view.setUint16(at + 12, 100, true);
    view.setUint8(at + 14, 0b001001);
  });
  const bounds = [0, 1, 2].map((axis) => {
    const values = points.map(
      (point) =>
        Math.round(point[axis] / steps[axis]) * steps[axis] + offset[axis],
    );
    return [Math.min(...values), Math.max(...values)];
  });
  writeHeader(view, {
    format: 2,
    length,
    points: points.length,
    scale,
    offset,
    bounds,
  });
  return buffer;
}

/** A file of makeLas as point format 4 or 5: with 29 bytes about a waveform in each record. */
export function withWaveforms(las, format) {
  const { length } = FORMATS[format];
  const points = new DataView(las).getUint32(LEGACY_POINT_COUNT, true);
  // The header of LAS 1.3 also says where the waveforms are.
  const start = LAS_1_3_HEADER_SIZE;
  const grown = new Uint8Array(start + points * length).fill(7, start);
  grown.set(new Uint8Array(las, 0, LAS_1_2_HEADER_SIZE));
  for (let i = 0; i < points; i++)
    grown.set(
      new Uint8Array(
        las,
        LAS_1_2_HEADER_SIZE + i * FORMATS[3].length,
        length - 29,
      ),
      start + i * length,
    );
  const view = new DataView(grown.buffer);
  view.setUint8(VERSION_MINOR, 3);
  view.setUint16(HEADER_SIZE, start, true);
  view.setUint32(POINT_DATA_AT, start, true);
  view.setUint8(POINT_FORMAT, format);
  view.setUint16(RECORD_LENGTH, length, true);
  return grown.buffer;
}

/**
 * Adds extra bytes to the records of a LAS file made here. `described` becomes
 * the record that describes them: [{ name, type, options }], LAS type codes.
 * `write(view, at, i)` fills the `bytes` new bytes of point i.
 */
export function withExtraBytes(las, { bytes, described, write }) {
  const source = new DataView(las);
  const start = source.getUint32(POINT_DATA_AT, true);
  const length = source.getUint16(RECORD_LENGTH, true);
  const points = source.getUint32(LEGACY_POINT_COUNT, true);
  const record = 54 + 192 * described.length;
  const grown = new Uint8Array(start + record + points * (length + bytes));
  grown.set(new Uint8Array(las, 0, start));
  const view = new DataView(grown.buffer);
  const text = (at, value) => grown.set(new TextEncoder().encode(value), at);
  text(start + 2, "LASF_Spec");
  view.setUint16(start + 18, 4, true);
  view.setUint16(start + 20, record - 54, true);
  described.forEach(({ name, type, options = 0 }, i) => {
    const at = start + 54 + 192 * i;
    view.setUint8(at + 2, type);
    view.setUint8(at + 3, options);
    text(at + 4, name);
  });
  view.setUint32(POINT_DATA_AT, start + record, true);
  view.setUint32(RECORD_COUNT, 1, true);
  view.setUint16(RECORD_LENGTH, length + bytes, true);
  for (let i = 0; i < points; i++) {
    const at = start + record + i * (length + bytes);
    grown.set(new Uint8Array(las, start + i * length, length), at);
    write(view, at + length, i);
  }
  return grown.buffer;
}
