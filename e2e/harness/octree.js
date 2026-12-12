// Reads a stored Potree 2 octree back into the same rows as las.js. Written from the format, not from the converter's code.
import { MeshoptDecoder } from "/node_modules/meshoptimizer/meshopt_decoder.mjs";
import { openOctreeFile } from "/packages/converter/dist/index.js";

const READ = {
  int8: (view, at) => view.getInt8(at),
  uint8: (view, at) => view.getUint8(at),
  int16: (view, at) => view.getInt16(at, true),
  uint16: (view, at) => view.getUint16(at, true),
  int32: (view, at) => view.getInt32(at, true),
  float: (view, at) => view.getFloat32(at, true),
  double: (view, at) => view.getFloat64(at, true),
};
const COLUMNS = [
  "position",
  "intensity",
  "return number",
  "number of returns",
  "classification",
  "classification flags",
  "scan angle",
  "scan angle rank",
  "user data",
  "point source id",
  "gps-time",
  "rgb",
  "NIR",
  "Amplitude",
];
/** A compressed node holds these as Morton codes, of this many bytes. */
const MORTON_BYTES = { position: 16, rgb: 8 };
const RECORD_BYTES = 22;
const PROXY = 2;

/** Every point as one row of text, sorted. The positions are in steps of the source's own grid. */
export async function octreeRows(id, { scale, offset }) {
  const { metadata, nodes } = await readOctree(id);
  const wanted = COLUMNS.filter((name) =>
    metadata.attributes.some((attribute) => attribute.name === name),
  );
  const toSource = (value, i) =>
    Math.round(
      (value * metadata.scale[i] + metadata.offset[i] - offset[i]) / scale[i],
    );
  return nodes
    .flatMap(({ points, columns }) =>
      Array.from({ length: points }, (_, point) =>
        wanted
          .flatMap((name) =>
            name === "position"
              ? columns.get(name)(point).map(toSource)
              : columns.get(name)(point),
          )
          .join(),
      ),
    )
    .sort();
}

/** The sum of the first value of each attribute that `names` lists. */
export async function octreeSums(id, names) {
  const { nodes } = await readOctree(id);
  return names.map((name) =>
    nodes.reduce((sum, { points, columns }) => {
      for (let point = 0; point < points; point++)
        sum += columns.get(name)(point)[0];
      return sum;
    }, 0),
  );
}

/** Every value of the attributes that `names` lists, one row a point. */
export async function octreeValues(id, names) {
  const { nodes } = await readOctree(id);
  return nodes.flatMap(({ points, columns }) =>
    Array.from({ length: points }, (_, point) =>
      names.flatMap((name) => columns.get(name)(point)),
    ),
  );
}

/**
 * How the points are shared out among the nodes. `close` counts those nearer to another of their inner node than
 * the spacing of its level. `uncovered` counts those without a point in the nodes above that is within the spacing
 * of their parent: each node must have taken all the points it has room for.
 */
export async function octreeSpacing(id) {
  const { metadata, nodes } = await readOctree(id);
  const tolerance = Math.min(...metadata.scale) / 100;
  const named = new Map(
    nodes.map(({ name, points, columns }) => [
      name,
      Array.from({ length: points }, (_, point) =>
        columns
          .get("position")(point)
          .map((value, axis) => value * metadata.scale[axis]),
      ),
    ]),
  );
  const inner = new Set(
    nodes.flatMap(({ name }) =>
      Array.from({ length: name.length - 1 }, (_, i) => name.slice(0, i + 1)),
    ),
  );
  const spacingOf = (name) => metadata.spacing / 2 ** (name.length - 1);
  let [close, uncovered] = [0, 0];
  for (const [name, points] of named) {
    if (inner.has(name))
      close +=
        points.length -
        withNone(points, points, spacingOf(name) - tolerance, true);
    if (name === "r") continue;
    const above = Array.from(
      { length: name.length - 1 },
      (_, i) => named.get(name.slice(0, i + 1)) ?? [],
    ).flat();
    uncovered += withNone(
      points,
      above,
      spacingOf(name.slice(0, -1)) + tolerance,
      false,
    );
  }
  return {
    levels: Math.max(...[...named.keys()].map((name) => name.length)),
    inner: [...inner].filter((name) => named.has(name)).length,
    close,
    uncovered,
  };
}

/** How many of `points` have none of `others` nearer than `distance`. With `samePoints`, a point does not count itself. */
function withNone(points, others, distance, samePoints) {
  const key = (x, y, z) => `${x},${y},${z}`;
  const cells = new Map();
  others.forEach((point, i) => {
    const cell = key(...point.map((value) => Math.floor(value / distance)));
    if (cells.has(cell)) cells.get(cell).push(i);
    else cells.set(cell, [i]);
  });
  const around = [-1, 0, 1].flatMap((x) =>
    [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((z) => [x, y, z])),
  );
  return points.filter(
    (point, at) =>
      !around.some((step) =>
        (
          cells.get(
            key(
              ...point.map(
                (value, axis) => Math.floor(value / distance) + step[axis],
              ),
            ),
          ) ?? []
        ).some(
          (i) =>
            (!samePoints || i !== at) &&
            Math.hypot(...others[i].map((value, axis) => value - point[axis])) <
              distance,
        ),
      ),
  ).length;
}

async function readOctree(id) {
  const metadata = JSON.parse(
    await (await openOctreeFile(id, "metadata.json")).text(),
  );
  const hierarchy = new DataView(
    await (await openOctreeFile(id, "hierarchy.bin")).arrayBuffer(),
  );
  const nodes = [...nodesOf(hierarchy, 0, metadata.hierarchy.firstChunkSize)];
  const octree = await openOctreeFile(id, "octree.bin");
  const read = {
    BROTLI: compressedNodes,
    MESHOPT: meshoptNodes,
    DEFAULT: plainNodes,
  }[metadata.encoding];
  if (!read) throw new Error(`An octree in ${metadata.encoding}`);
  return { metadata, nodes: await read(octree, nodes, metadata.attributes) };
}

async function compressedNodes(octree, nodes, attributes) {
  const contents = await decompressOnServer(octree, nodes);
  return nodes.map(({ name, points }, i) => ({
    name,
    points,
    columns: columnsOf(contents[i], points, attributes),
  }));
}

/** In Morton order, with each point filled up to a multiple of four bytes. */
async function meshoptNodes(octree, nodes, attributes) {
  await MeshoptDecoder.ready;
  const stride =
    Math.ceil(attributes.reduce((sum, { size }) => sum + size, 0) / 4) * 4;
  return Promise.all(
    nodes.map(async ({ name, points, offset, bytes }) => {
      const records = new Uint8Array(points * stride);
      MeshoptDecoder.decodeVertexBuffer(
        records,
        points,
        stride,
        new Uint8Array(
          await octree.slice(offset, offset + bytes).arrayBuffer(),
        ),
      );
      return {
        name,
        points,
        columns: recordsOf(new DataView(records.buffer), stride, attributes),
      };
    }),
  );
}

function plainNodes(octree, nodes, attributes) {
  const stride = attributes.reduce((sum, { size }) => sum + size, 0);
  return Promise.all(
    nodes.map(async ({ name, points, offset, bytes }) => {
      if (bytes !== points * stride)
        throw new Error(`A node of ${points} points has ${bytes} bytes`);
      return {
        name,
        points,
        columns: recordsOf(
          new DataView(
            await octree.slice(offset, offset + bytes).arrayBuffer(),
          ),
          stride,
          attributes,
        ),
      };
    }),
  );
}

/** For each attribute, what reads the values of a point: a node has one point after the other. */
function recordsOf(view, stride, attributes) {
  const columns = new Map();
  let start = 0;
  for (const attribute of attributes) {
    const at = start;
    columns.set(attribute.name, (point) =>
      Array.from({ length: attribute.numElements }, (_, i) =>
        READ[attribute.type](
          view,
          point * stride + at + i * attribute.elementSize,
        ),
      ),
    );
    start += attribute.size;
  }
  return columns;
}

/** The nodes that hold points, through the parts that the hierarchy is split in. A part lists its nodes level by level. */
function* nodesOf(hierarchy, start, size, root = "r") {
  const names = [root];
  for (let at = start; at < start + size; at += RECORD_BYTES) {
    const name = names[(at - start) / RECORD_BYTES];
    const offset = Number(hierarchy.getBigUint64(at + 6, true));
    const bytes = Number(hierarchy.getBigUint64(at + 14, true));
    if (hierarchy.getUint8(at) === PROXY) {
      yield* nodesOf(hierarchy, offset, bytes, name);
      continue;
    }
    for (let child = 0; child < 8; child++)
      if (hierarchy.getUint8(at + 1) & (1 << child)) names.push(name + child);
    if (bytes > 0)
      yield { name, offset, bytes, points: hierarchy.getUint32(at + 2, true) };
  }
}

/** The page has no Brotli decoder: the harness server decompresses the nodes. */
async function decompressOnServer(octree, nodes) {
  const request = new Blob(
    nodes.flatMap(({ offset, bytes }) => [
      new Uint32Array([bytes]),
      octree.slice(offset, offset + bytes),
    ]),
  );
  const response = await fetch("/brotli", { method: "POST", body: request });
  if (!response.ok) throw new Error(await response.text());
  const answer = await response.arrayBuffer();
  const contents = [];
  for (let at = 0; at < answer.byteLength;) {
    const size = new DataView(answer, at).getUint32(0, true);
    contents.push(new DataView(answer, at + 4, size));
    at += 4 + size;
  }
  return contents;
}

/** For each attribute, what reads the values of a point: a node has one attribute after the other. */
function columnsOf(view, points, attributes) {
  const columns = new Map();
  let end = 0;
  for (const attribute of attributes) {
    const start = end;
    const bytes = MORTON_BYTES[attribute.name] ?? attribute.size;
    columns.set(attribute.name, (point) =>
      valuesAt(view, start + point * bytes, attribute),
    );
    end += points * bytes;
  }
  if (end !== view.byteLength)
    throw new Error(
      `A node of ${points} points has ${view.byteLength} bytes instead of ${end}`,
    );
  return columns;
}

function valuesAt(view, at, { name, type, numElements, elementSize }) {
  if (name === "position") {
    const low = unweave(view.getBigUint64(at + 8, true));
    return unweave(view.getBigUint64(at, true)).map(
      (value, i) => value * 65536 + low[i],
    );
  }
  if (name === "rgb") return unweave(view.getBigUint64(at, true));
  return Array.from({ length: numElements }, (_, i) =>
    READ[type](view, at + i * elementSize),
  );
}

/** The three 16-bit numbers whose bits take turns in a Morton code. */
function unweave(code) {
  const [low, high] = [Number(code & 0xffffffn), Number(code >> 24n)];
  const out = [0, 0, 0];
  for (let bit = 0; bit < 24; bit++) {
    out[bit % 3] |= ((low >>> bit) & 1) << Math.floor(bit / 3);
    out[bit % 3] |= ((high >>> bit) & 1) << (8 + Math.floor(bit / 3));
  }
  return out;
}
