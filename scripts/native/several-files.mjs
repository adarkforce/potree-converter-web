// Converts two LAS files into one octree with the native command, and checks every point.
// Grids that nest (a step that is a whole number of the finest, offsets whole steps apart) keep every
// coordinate exactly; grids that do not (feet and metres) get a warning, and no point moves by more than
// half a step of the octree's grid.
//
//   npm run build:native
//   node scripts/native/several-files.mjs [build/native/PotreeConverter]
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const converter = resolve(
  process.argv[2] ??
    join(import.meta.dirname, "../../build/native/PotreeConverter"),
);
const work = mkdtempSync(join(tmpdir(), "several-files-"));

/** mulberry32: the same points for the same seed. */
function random(seed) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A LAS 1.2 file of point format 0 with `count` random points of its own grid, and their coordinates. Its
 * header's box is 0.4 mm wider than the points, as headers rounded to fewer digits are: off the grid.
 * `lowEdge` moves its low side: a positive one leaves the lowest points out, by up to 1.5 steps of the file.
 */
function lasFile(
  path,
  { scale, offset, count, seed, size = [80, 60, 12], lowEdge = -0.0004 },
) {
  const next = random(seed);
  const steps = Array.from({ length: count }, () =>
    [0, 1, 2].map((axis) => Math.round((next() * size[axis]) / scale)),
  );
  const world = steps.map((point) =>
    point.map((step, axis) => step * scale + offset[axis]),
  );
  const buffer = new ArrayBuffer(227 + count * 20);
  const view = new DataView(buffer);
  for (const [i, code] of [..."LASF"].entries())
    view.setUint8(i, code.charCodeAt(0));
  view.setUint8(24, 1);
  view.setUint8(25, 2);
  view.setUint16(94, 227, true);
  view.setUint32(96, 227, true);
  view.setUint8(104, 0);
  view.setUint16(105, 20, true);
  view.setUint32(107, count, true);
  view.setUint32(111, count, true);
  for (let axis = 0; axis < 3; axis++) {
    const values = world.map((point) => point[axis]);
    view.setFloat64(131 + 8 * axis, scale, true);
    view.setFloat64(155 + 8 * axis, offset[axis], true);
    view.setFloat64(179 + 16 * axis, Math.max(...values) + 0.0004, true);
    view.setFloat64(187 + 16 * axis, Math.min(...values) + lowEdge, true);
  }
  steps.forEach((point, i) => {
    point.forEach((step, axis) =>
      view.setInt32(227 + i * 20 + 4 * axis, step, true),
    );
    view.setUint8(227 + i * 20 + 14, 0b001001);
  });
  writeFileSync(path, Buffer.from(buffer));
  return world;
}

/** Converts the files, and compares the octree's positions with theirs, on the octree's grid. */
function convert(name, files) {
  const paths = files.map((file, i) => join(work, `${name}-${i}.las`));
  const world = files.flatMap((file, i) => lasFile(paths[i], file));
  const out = join(work, name);
  const run = spawnSync(
    converter,
    [...paths, "-o", out, "--encoding", "DEFAULT"],
    { encoding: "utf8" },
  );
  if (run.status !== 0)
    throw new Error(`${name}: exit ${run.status}
${run.stderr}`);
  const log = run.stdout + run.stderr;
  const { scale, offset, attributes, points } = JSON.parse(
    readFileSync(join(out, "metadata.json"), "utf8"),
  );
  const record = attributes.reduce((sum, attribute) => sum + attribute.size, 0);
  const octree = readFileSync(join(out, "octree.bin"));
  const found = [];
  for (let at = 0; at < octree.length; at += record)
    found.push(
      [0, 1, 2].map((axis) => octree.readInt32LE(at + 4 * axis)).join(),
    );
  let offGrid = 0,
    moved = 0;
  const expected = world.map((point) =>
    point
      .map((value, axis) => {
        const steps = (value - offset[axis]) / scale[axis];
        if (Math.abs(steps - Math.round(steps)) > 1e-3) offGrid++; // doubles near 4.5e6 m round by about 1e-6 of a step
        moved = Math.max(moved, Math.abs(steps - Math.round(steps)));
        return Math.round(steps);
      })
      .join(),
  );
  found.sort();
  expected.sort();
  const same =
    found.length === expected.length &&
    found.every((row, i) => row === expected[i]);
  return { points, same, offGrid, moved, warned: /do not nest/.test(log) };
}

const checks = [];
try {
  const nesting = convert("nesting", [
    { scale: 0.001, offset: [500000, 4500000, 100], count: 3000, seed: 1 },
    {
      scale: 0.01,
      offset: [500000.003, 4500000.007, 100.002],
      count: 3000,
      seed: 2,
    },
  ]);
  checks.push([
    "nesting grids: every coordinate exact",
    nesting.same && nesting.offGrid === 0 && !nesting.warned,
    nesting,
  ]);
  const tight = convert("tight", [
    { scale: 0.001, offset: [500000, 4500000, 100], count: 3000, seed: 5 },
    {
      scale: 0.01,
      offset: [500000, 4500000, 100],
      count: 3000,
      seed: 6,
      lowEdge: 0.012,
    },
  ]);
  checks.push([
    "a coarser file whose box leaves its lowest points out by 1.2 of its steps: every coordinate exact",
    tight.same && tight.offGrid === 0,
    tight,
  ]);
  const feet = convert("feet", [
    { scale: 0.001, offset: [500000, 4500000, 100], count: 3000, seed: 3 },
    { scale: 0.0003048, offset: [500000, 4500000, 100], count: 3000, seed: 4 },
  ]);
  checks.push([
    "feet and metres: a warning, and no point moves by more than half a step",
    feet.same && feet.warned && feet.moved <= 0.5 + 1e-9,
    feet,
  ]);
} finally {
  rmSync(work, { recursive: true, force: true });
}
for (const [name, passed, result] of checks)
  console.log(`${passed ? "ok  " : "FAIL"} ${name} ${JSON.stringify(result)}`);
process.exit(checks.every(([, passed]) => passed) ? 0 : 1);
