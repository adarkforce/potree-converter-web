// Whether two Potree 2 octrees on disk hold the same points: node by node first, then, where nodes differ, the
// whole octree as a set of records. For BROTLI and DEFAULT (uncompressed) octrees.
//
//   node scripts/native/compare.mjs OCTREE_A OCTREE_B
//
// The native and the browser's build, run with the same number of threads, give the same points. Threads append
// points to the chunks in any order, so the sampler can choose other points for a few nodes, in any two runs: the
// whole octree is then compared as a set. Exit code 0 when the points are the same.
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";

const [first, second] = process.argv.slice(2);
if (!second) throw new Error("usage: compare.mjs OCTREE_A OCTREE_B");
const RECORD_BYTES = 22;
const PROXY = 2;
/** A compressed node holds these as Morton codes, of this many bytes. */
const MORTON_BYTES = { position: 16, rgb: 8 };

function nodesOf(hierarchy, start, size, root, out) {
  const names = [root];
  for (let at = start; at < start + size; at += RECORD_BYTES) {
    const name = names[(at - start) / RECORD_BYTES];
    const offset = Number(hierarchy.readBigUInt64LE(at + 6));
    const bytes = Number(hierarchy.readBigUInt64LE(at + 14));
    if (hierarchy.readUInt8(at) === PROXY) {
      nodesOf(hierarchy, offset, bytes, name, out);
      continue;
    }
    for (let child = 0; child < 8; child++)
      if (hierarchy.readUInt8(at + 1) & (1 << child)) names.push(name + child);
    out.set(name, { offset, bytes, points: hierarchy.readUInt32LE(at + 2) });
  }
  return out;
}

function open(directory) {
  const metadata = JSON.parse(
    readFileSync(join(directory, "metadata.json"), "utf8"),
  );
  const hierarchy = readFileSync(join(directory, "hierarchy.bin"));
  const nodes = nodesOf(
    hierarchy,
    0,
    metadata.hierarchy.firstChunkSize,
    "r",
    new Map(),
  );
  const descriptor = openSync(join(directory, "octree.bin"), "r");
  const read = ({ offset, bytes }) => {
    const buffer = Buffer.alloc(bytes);
    readSync(descriptor, buffer, 0, bytes, offset);
    return metadata.encoding === "BROTLI"
      ? brotliDecompressSync(buffer)
      : buffer;
  };
  return { metadata, nodes, read, close: () => closeSync(descriptor) };
}

/** Each point's bytes, attribute after attribute, as one string. */
function records(content, points, metadata) {
  const widths = metadata.attributes.map(({ name, size }) =>
    metadata.encoding === "BROTLI" ? (MORTON_BYTES[name] ?? size) : size,
  );
  const out = new Array(points);
  if (metadata.encoding === "BROTLI") {
    // Attribute after attribute: all the points' positions, then all their colours, and so on.
    const starts = [];
    let at = 0;
    for (const width of widths) {
      starts.push(at);
      at += width * points;
    }
    for (let point = 0; point < points; point++)
      out[point] = widths
        .map((width, i) =>
          content.toString(
            "latin1",
            starts[i] + point * width,
            starts[i] + (point + 1) * width,
          ),
        )
        .join("");
  } else {
    const stride = widths.reduce((sum, width) => sum + width, 0);
    for (let point = 0; point < points; point++)
      out[point] = content.toString(
        "latin1",
        point * stride,
        (point + 1) * stride,
      );
  }
  return out.sort();
}

const a = open(first);
const b = open(second);
const same = (key) =>
  JSON.stringify(a.metadata[key]) === JSON.stringify(b.metadata[key]);
const keys = [
  "points",
  "encoding",
  "scale",
  "offset",
  "spacing",
  "boundingBox",
  "attributes",
];
for (const key of keys)
  if (!same(key))
    console.log(
      `metadata.${key} differs: ${JSON.stringify(a.metadata[key]).slice(0, 200)} / ${JSON.stringify(b.metadata[key]).slice(0, 200)}`,
    );

/** Two 32-bit hashes of each record, summed: equal sums mean the same points, whichever node holds them. */
function pointSums() {
  const sums = [0, 0, 0];
  return {
    sums,
    add(content, points, metadata) {
      for (const record of records(content, points, metadata)) {
        let [h, k] = [0x811c9dc5, 0x9e3779b9];
        for (let i = 0; i < record.length; i++) {
          const c = record.charCodeAt(i);
          h = Math.imul(h ^ c, 0x01000193);
          k = Math.imul(k ^ c, 0x85ebca6b) ^ (k >>> 13);
        }
        sums[0] = (sums[0] + (h >>> 0)) % 2 ** 32;
        sums[1] = (sums[1] + (k >>> 0)) % 2 ** 32;
        sums[2]++;
      }
    },
  };
}

const counts = {
  nodes: 0,
  points: 0,
  identical: 0,
  reordered: 0,
  reorderedPoints: 0,
  moved: 0,
  movedPoints: 0,
};
const [left, right] = [pointSums(), pointSums()];
const moved = [];
for (const name of new Set([...a.nodes.keys(), ...b.nodes.keys()])) {
  const [nodeA, nodeB] = [a.nodes.get(name), b.nodes.get(name)];
  counts.nodes++;
  counts.points += nodeA?.points ?? 0;
  const contentA = nodeA && nodeA.bytes > 0 ? a.read(nodeA) : null;
  const contentB = nodeB && nodeB.bytes > 0 ? b.read(nodeB) : null;
  if (
    nodeA &&
    nodeB &&
    nodeA.points === nodeB.points &&
    (contentA === contentB ||
      (contentA && contentB && contentA.equals(contentB)))
  ) {
    counts.identical++;
    continue;
  }
  const recordsA = contentA ? records(contentA, nodeA.points, a.metadata) : [];
  const recordsB = contentB ? records(contentB, nodeB.points, b.metadata) : [];
  if (
    recordsA.length === recordsB.length &&
    recordsA.every((row, i) => row === recordsB[i])
  ) {
    counts.reordered++;
    counts.reorderedPoints += recordsA.length;
    continue;
  }
  counts.moved++;
  counts.movedPoints += Math.max(recordsA.length, recordsB.length);
  moved.push(
    `${name}: ${nodeA?.points ?? "none"} / ${nodeB?.points ?? "none"}`,
  );
  if (contentA) left.add(contentA, nodeA.points, a.metadata);
  if (contentB) right.add(contentB, nodeB.points, b.metadata);
}
a.close();
b.close();
console.log(JSON.stringify(counts));
if (moved.length > 0)
  console.log(
    `Nodes where the points differ, ${moved.length}: ${moved.slice(0, 12).join(", ")}`,
  );
const samePoints =
  left.sums.every((sum, i) => sum === right.sums[i]) && keys.every(same);
const equal = samePoints && moved.length === 0;
console.log(
  equal
    ? "SAME OCTREE"
    : samePoints
      ? `SAME POINTS, ${counts.movedPoints} of them in other nodes`
      : "DIFFERENT POINTS",
);
process.exit(samePoints ? 0 : 1);
