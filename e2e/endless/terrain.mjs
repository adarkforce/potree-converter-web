// An octree that nobody stores: each node is computed from its place. A square
// of land 1049 km on a side, with points 2 cm apart.
import { brotliCompressSync, constants } from "node:zlib";

export const SIDE = 2 ** 20;
const LEVELS = 20;
const SCALE = 0.001;
/** A node has a point in each cell of a grid, moved a little. */
const GRID = 55;
const NODE_POINTS = GRID * GRID;
/** Levels in a piece of hierarchy.bin, as PotreeConverter writes it. */
const STEP = 4;
/** Bytes set apart for each node in both files, so that an offset tells which node it is. */
const SLOT = 2n ** 17n;
/** A record of hierarchy.bin, and its kinds of node. */
const RECORD_BYTES = 22;
const [NORMAL, LEAF, PROXY] = [0, 1, 2];
/** A compressed node is padded to this: its size has to be known before it is computed. */
const COMPRESSED_BYTES = 112_000;

const WAVES = Array.from({ length: 19 }, (_, i) => {
  const length = SIDE / 2 ** (i + 1);
  const turn = i * 2.399963;
  return {
    x: Math.cos(turn) / length,
    y: Math.sin(turn) / length,
    height: length * 0.002,
    phase: i * 0.21,
  };
});
const MIDDLE = WAVES.reduce((sum, { height }) => sum + height, 0);
const TOP = 2 * MIDDLE;
const STEEPEST = WAVES.reduce(
  (sum, { x, y, height }) => sum + 8 * Math.hypot(x, y) * height,
  0,
);
/** The land in a cell of side 1 is at most this far above or below the cell's middle. */
const RISE = STEEPEST * Math.SQRT1_2 + 0.01;

/** Metres above the lowest place. The waves are made of parabolas, which are faster than sines. */
export function heightAt(x, y) {
  let height = MIDDLE;
  for (let i = 0; i < WAVES.length; i++) {
    const wave = WAVES[i];
    let turn = x * wave.x + y * wave.y + wave.phase;
    turn -= Math.floor(turn);
    const side = turn < 0.5 ? turn - 0.25 : turn - 0.75;
    height +=
      turn < 0.5
        ? wave.height * (1 - 16 * side * side)
        : wave.height * (16 * side * side - 1);
  }
  return height;
}

const writesNothing = () => {};

/** How each attribute of point `i` is written at a place of a file, in the order of the file. */
const ATTRIBUTES = [
  {
    name: "position",
    type: "int32",
    size: 12,
    elements: 3,
    write: (view, at, points, i) => {
      for (let axis = 0; axis < 3; axis++)
        view.setInt32(at + axis * 4, points.position[i * 3 + axis], true);
    },
  },
  {
    name: "intensity",
    type: "uint16",
    size: 2,
    elements: 1,
    write: (view, at, points, i) =>
      view.setUint16(at, points.intensity[i], true),
  },
  {
    name: "return number",
    type: "uint8",
    size: 1,
    elements: 1,
    write: (view, at) => view.setUint8(at, 1),
  },
  {
    name: "number of returns",
    type: "uint8",
    size: 1,
    elements: 1,
    write: (view, at, points, i) => view.setUint8(at, points.open[i] ? 1 : 2),
  },
  {
    name: "classification flags",
    type: "uint8",
    size: 1,
    elements: 1,
    write: writesNothing,
  },
  {
    name: "classification",
    type: "uint8",
    size: 1,
    elements: 1,
    write: (view, at, points, i) => view.setUint8(at, points.open[i] ? 2 : 5),
  },
  {
    name: "user data",
    type: "uint8",
    size: 1,
    elements: 1,
    write: writesNothing,
  },
  {
    name: "scan angle",
    type: "int16",
    size: 2,
    elements: 1,
    write: writesNothing,
  },
  {
    name: "point source id",
    type: "uint16",
    size: 2,
    elements: 1,
    write: writesNothing,
  },
  {
    name: "gps-time",
    type: "double",
    size: 8,
    elements: 1,
    write: writesNothing,
  },
  {
    name: "rgb",
    type: "uint16",
    size: 6,
    elements: 3,
    write: (view, at, points, i) => {
      for (let channel = 0; channel < 3; channel++)
        view.setUint16(at + channel * 2, points.rgb[i * 3 + channel], true);
    },
  },
];
const POINT_BYTES = ATTRIBUTES.reduce((sum, { size }) => sum + size, 0);

/** With BROTLI, one attribute after the other, and the bits of x, y and z (or red, green and blue) in turns. */
const COLUMNS = ATTRIBUTES.map((attribute) => {
  if (attribute.name === "position") {
    return {
      ...attribute,
      size: 16,
      write: (view, at, { position }, i) => {
        const [x, y, z] = position.subarray(i * 3, i * 3 + 3);
        view.setBigUint64(at, interleaved(x >>> 16, y >>> 16, z >>> 16), true);
        view.setBigUint64(
          at + 8,
          interleaved(x & 0xffff, y & 0xffff, z & 0xffff),
          true,
        );
      },
    };
  }
  if (attribute.name !== "rgb") return attribute;
  return {
    ...attribute,
    size: 8,
    write: (view, at, { rgb }, i) =>
      view.setBigUint64(
        at,
        interleaved(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]),
        true,
      ),
  };
});

/** The bits of each byte, each with room for two others after it. */
const SPREAD = Array.from({ length: 256 }, (_, byte) => {
  let bits = 0n;
  for (let bit = 7; bit >= 0; bit--)
    bits = (bits << 3n) | BigInt((byte >> bit) & 1);
  return bits;
});
const spread = (value) => SPREAD[value & 255] | (SPREAD[value >> 8] << 24n);
const interleaved = (a, b, c) =>
  spread(a) | (spread(b) << 1n) | (spread(c) << 2n);

const sideAt = (level) => SIDE / 2 ** level;

/** The cells above this square of land that it passes through. */
function cellsAt(level, x, y) {
  const side = sideAt(level);
  const middle = heightAt((x + 0.5) * side, (y + 0.5) * side) / side;
  return {
    low: Math.max(0, Math.floor(middle - RISE)),
    high: Math.floor(middle + RISE),
  };
}

/** The eight children, null where there is no land. The order is Potree's: x counts 4, y 2, z 1. */
function childrenOf({ level, x, y, z }) {
  if (level === LEVELS) return [];
  return [0, 1, 2, 3].flatMap((quarter) => {
    const [childX, childY] = [x * 2 + (quarter >> 1), y * 2 + (quarter & 1)];
    const { low, high } = cellsAt(level + 1, childX, childY);
    return [z * 2, z * 2 + 1].map((childZ) =>
      childZ >= low && childZ <= high
        ? { level: level + 1, x: childX, y: childY, z: childZ }
        : null,
    );
  });
}

/** The nodes of the piece of hierarchy that starts here, breadth first. */
function pieceOf(root) {
  const nodes = [root];
  for (const node of nodes)
    if (node.level < root.level + STEP)
      nodes.push(...childrenOf(node).filter(Boolean));
  return nodes;
}

const pieceBytes = (root) => pieceOf(root).length * RECORD_BYTES;

/** Nodes are numbered level by level. The last ones are beyond the integers that a double can count. */
function offsetOf({ level, x, y, z }) {
  let place = 0n;
  for (let bit = level - 1; bit >= 0; bit--)
    place =
      place * 4n +
      BigInt(
        (Math.floor(x / 2 ** bit) % 2) * 2 + (Math.floor(y / 2 ** bit) % 2),
      );
  const before = (4n ** BigInt(level) - 1n) / 3n;
  return ((before + place) * 4n + BigInt(z - cellsAt(level, x, y).low)) * SLOT;
}

/** The node whose slot starts at this offset: offsetOf backwards. */
function nodeAt(offset) {
  const number = offset / SLOT;
  let place = number / 4n;
  let level = 0;
  for (; place >= 4n ** BigInt(level); level++) place -= 4n ** BigInt(level);
  let [x, y] = [0, 0];
  for (let bit = 0; bit < level; bit++, place /= 4n) {
    x += Number((place / 2n) % 2n) * 2 ** bit;
    y += Number(place % 2n) * 2 ** bit;
  }
  return { level, x, y, z: cellsAt(level, x, y).low + Number(number % 4n) };
}

export function metadata(encoding) {
  const ranges = {
    position: [
      [0, 0, 0],
      [SIDE, SIDE, TOP],
    ],
    rgb: [
      [0, 0, 0],
      [255, 255, 255],
    ],
    "gps-time": [[0], [1e6]],
  };
  return JSON.stringify({
    version: "2.0",
    name: "endless",
    description: "",
    projection: "",
    encoding,
    points: Math.round((NODE_POINTS * 4 ** (LEVELS + 1)) / 3),
    hierarchy: {
      firstChunkSize: pieceBytes({ level: 0, x: 0, y: 0, z: 0 }),
      stepSize: STEP,
      depth: LEVELS,
    },
    offset: [0, 0, 0],
    scale: [SCALE, SCALE, SCALE],
    spacing: SIDE / 64,
    boundingBox: { min: [0, 0, 0], max: [SIDE, SIDE, SIDE] },
    attributes: ATTRIBUTES.map(({ name, type, size, elements }) => {
      const [min, max] = ranges[name] ?? [[0], [255]];
      return {
        name,
        description: "",
        size,
        numElements: elements,
        elementSize: size / elements,
        type,
        min,
        max,
        scale: [1],
        offset: [0],
      };
    }),
  });
}

/** `hollow`: the first node has no points, as some converters write it. */
export function hierarchyBytes(offset, encoding, hollow = false) {
  const root = nodeAt(offset);
  const nodes = pieceOf(root);
  const bytes = Buffer.alloc(nodes.length * RECORD_BYTES);
  const size =
    encoding === "BROTLI" ? COMPRESSED_BYTES : NODE_POINTS * POINT_BYTES;
  nodes.forEach((node, i) => {
    const children = childrenOf(node);
    const continues =
      node.level === root.level + STEP && children.some(Boolean);
    bytes.writeUInt8(
      continues ? PROXY : children.some(Boolean) ? NORMAL : LEAF,
      i * RECORD_BYTES,
    );
    bytes.writeUInt8(
      children.reduce(
        (mask, child, index) => mask | (child ? 1 << index : 0),
        0,
      ),
      i * RECORD_BYTES + 1,
    );
    const empty = hollow && node.level === 0;
    bytes.writeUInt32LE(empty ? 0 : NODE_POINTS, i * RECORD_BYTES + 2);
    bytes.writeBigInt64LE(offsetOf(node), i * RECORD_BYTES + 6);
    bytes.writeBigInt64LE(
      BigInt(continues ? pieceBytes(node) : empty ? 0 : size),
      i * RECORD_BYTES + 14,
    );
  });
  return bytes;
}

/** The same numbers for the same node, always. */
function randomOf({ level, x, y, z }) {
  let state =
    (Math.imul(x, 0x9e3779b1) ^
      Math.imul(y, 0x85ebca77) ^
      Math.imul(z, 0xc2b2ae3d) ^
      Math.imul(level, 0x27d4eb2f)) >>>
    0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Squares from 100 km down to 1 m, so that a picture tells how near it is. */
function shadeAt(x, y, z) {
  let shade = 0.6 + 0.4 * (z / TOP);
  for (let square = 100_000; square >= 1; square /= 10)
    if ((Math.floor(x / square) + Math.floor(y / square)) % 2 === 0)
      shade *= 0.88;
  return shade * 255;
}

function pointsOf(node) {
  const side = sideAt(node.level);
  const random = randomOf(node);
  const [low, high] = [node.z * side, (node.z + 1) * side - SCALE];
  const along = (start, cell) =>
    (start + Math.min(0.9999, Math.max(0, (cell + random()) / GRID))) * side;
  const points = {
    position: new Int32Array(NODE_POINTS * 3),
    rgb: new Uint8Array(NODE_POINTS * 3),
    intensity: new Uint16Array(NODE_POINTS),
    open: new Uint8Array(NODE_POINTS),
  };
  for (let i = 0; i < NODE_POINTS; i++) {
    let [x, y, z] = [0, 0, -1];
    for (let attempt = 0; attempt < 6 && (z < low || z > high); attempt++) {
      // After a place where the land is in the node above or below: any other.
      x = along(node.x, attempt === 0 ? i % GRID : random() * GRID - 0.5);
      y = along(
        node.y,
        attempt === 0 ? Math.floor(i / GRID) : random() * GRID - 0.5,
      );
      z = heightAt(x, y);
    }
    z = Math.min(high, Math.max(low, z));
    [x, y, z].forEach((value, axis) => {
      points.position[i * 3 + axis] = Math.round(value / SCALE);
    });
    const shade = shadeAt(x, y, z);
    points.rgb.set([shade, Math.min(255, shade * 1.05), shade * 0.7], i * 3);
    points.intensity[i] = (z / TOP) * 4000;
    points.open[i] = Math.floor(x / 1000) % 2;
  }
  return points;
}

/** Where each point of a node is, as x, y, z triplets in metres. `name` is Potree's: r, then the octant at each level. */
export function positionsOf(name) {
  let node = { level: 0, x: 0, y: 0, z: 0 };
  for (const octant of name.slice(1)) {
    node = {
      level: node.level + 1,
      x: node.x * 2 + (octant >> 2),
      y: node.y * 2 + ((octant >> 1) & 1),
      z: node.z * 2 + (octant & 1),
    };
  }
  return Array.from(pointsOf(node).position, (value) => value * SCALE);
}

function plainNode(points) {
  const bytes = Buffer.alloc(NODE_POINTS * POINT_BYTES);
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  let start = 0;
  for (const { size, write } of ATTRIBUTES) {
    if (write !== writesNothing)
      for (let i = 0; i < NODE_POINTS; i++)
        write(view, i * POINT_BYTES + start, points, i);
    start += size;
  }
  return bytes;
}

function compressedNode(points) {
  const bytes = Buffer.alloc(
    NODE_POINTS * COLUMNS.reduce((sum, { size }) => sum + size, 0),
  );
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  let start = 0;
  for (const { size, write } of COLUMNS) {
    if (write !== writesNothing)
      for (let i = 0; i < NODE_POINTS; i++)
        write(view, start + i * size, points, i);
    start += NODE_POINTS * size;
  }
  const packed = brotliCompressSync(bytes, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 1 },
  });
  if (packed.length > COMPRESSED_BYTES)
    throw new Error(`A compressed node needs ${packed.length} bytes.`);
  return Buffer.concat([
    packed,
    Buffer.alloc(COMPRESSED_BYTES - packed.length),
  ]);
}

export function nodeBytes(offset, encoding) {
  const points = pointsOf(nodeAt(offset));
  return encoding === "BROTLI" ? compressedNode(points) : plainNode(points);
}
