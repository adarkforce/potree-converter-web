// Writes docs/mutation-survivors.md from Stryker's JSON report and the review
// below; fails for a file that survives without a review, or a kind without a
// reason. After `npm run test:mutation`:
//   node scripts/mutation-survivors.mjs reports/mutation/mutation.json docs/mutation-survivors.md
import { readFileSync, writeFileSync } from "node:fs";

const [, , reportPath, outPath] = process.argv;
const report = JSON.parse(readFileSync(reportPath, "utf8"));

const KINDS = ["equivalent", "message or data", "browser only", "accepted"];

/**
 * The review of each file: the kind of a survivor by its line (`lines`, else
 * `default`), and one line of reason for each kind that occurs.
 */
const REVIEW = {
  "packages/converter/src/converter.ts": {
    default: "browser only",
    why: {
      "browser only": "`onLog` is called only from the conversion worker",
    },
  },
  "packages/converter/src/convertOptions.ts": {
    default: "message or data",
    lines: { 52: "equivalent" },
    why: {
      equivalent: "`Number.isFinite` already refuses what is not a number",
      "message or data": "the text of an error message",
    },
  },
  "packages/converter/src/errors.ts": {
    default: "equivalent",
    why: { equivalent: "the `true` values of a table used only for its keys" },
  },
  "packages/converter/src/las/lasHeader.ts": {
    default: "message or data",
    why: { "message or data": "the text of an error message" },
  },
  "packages/converter/src/las/lazRecords.ts": {
    default: "equivalent",
    lines: { 77: "message or data" },
    why: {
      equivalent:
        "an empty record at the very end is refused as no record; the user ID is always 14 characters and two NULs, so the regex variants match the same",
      "message or data":
        "a record of exactly 34 bytes is refused with the other of two messages",
    },
  },
  "packages/converter/src/support.ts": {
    default: "browser only",
    why: {
      "browser only":
        "the probe's file name is fetched only by `checkSupport` in a browser",
    },
  },
  "packages/converter/src/storage/octreeCheck.ts": {
    default: "equivalent",
    lines: { 44: "accepted" },
    why: {
      equivalent:
        "a loop back to the first chunk is found one step later, with the same reason",
      accepted:
        "only an input that the types forbid throws an error that is not about the octree",
    },
  },
  "packages/converter/src/worker/convert.ts": {
    default: "browser only",
    why: {
      "browser only":
        "the OPFS mount, the encoding names and the read error are used only with the wasm module in a worker",
    },
  },
  "packages/converter/src/worker/converterModule.ts": {
    default: "browser only",
    why: {
      "browser only":
        "whether the engine runs memory64 differs between Node 22 and 24, so no unit test can pin the probe",
    },
  },
  "packages/converter/src/worker/runConversion.ts": {
    default: "equivalent",
    lines: { 102: "accepted" },
    why: {
      equivalent:
        "the first mark never equals either empty value; a failed storage estimate gives the same mark as `undefined`",
      accepted: "measuring the storage at 2.0 s or 2.1 s: timing only",
    },
  },
  "app/src/country/countryFiles.ts": {
    default: "accepted",
    lines: { 106: "equivalent", 225: "message or data" },
    why: {
      equivalent:
        "`undefined` in place of `null` for a file that failed, which is tested the same way",
      "message or data": "the reason given when the cloud closes",
      accepted:
        "branches that no list of the Netherlands reaches (negative depth, missing index, cells above the files), the size of the index cache (memory only), and its boundary at 64 files",
    },
  },
  "app/src/country/countryList.ts": {
    default: "equivalent",
    why: {
      equivalent:
        "a loop one step past the end of a typed array, which reads nothing",
    },
  },
  "app/src/country/countryOctree.ts": {
    default: "equivalent",
    why: {
      equivalent:
        'cell 0 gives the root whichever of "1", "0" or "" its digits come from',
    },
  },
  "app/src/country/fileTable.ts": {
    default: "equivalent",
    why: { equivalent: "a loop one step past the end of a typed array" },
  },
  "app/src/country/nearby.ts": {
    default: "equivalent",
    why: {
      equivalent:
        "loops one step past the end of typed arrays, and removing duplicates from a list that has none",
    },
  },
  "app/src/country/nodeCache.ts": {
    default: "accepted",
    lines: { 28: "equivalent", 86: "equivalent" },
    why: {
      equivalent:
        "the regex without `^` still matches from the start; a missing entry ends in the `catch` that also gives null",
      accepted:
        "which of two halves of equal size is dropped, and forgetting a deleted entry (memory only)",
    },
  },
  "app/src/net/readPart.ts": {
    default: "accepted",
    lines: { 95: "equivalent", 136: "message or data", 174: "equivalent" },
    why: {
      equivalent:
        "rotating a list by 0, and a shortcut for when no name is failing",
      "message or data": "the reason given to a request that took too long",
      accepted:
        "boundaries on `performance.now()` and when an answer is noted (timing), and which of two errors an aborted read throws",
    },
  },
  "app/src/points/attributeLayout.ts": {
    default: "equivalent",
    why: {
      equivalent: 'an unknown attribute type is already kind 0, as "absent" is',
    },
  },
  "app/src/points/decoder.ts": {
    default: "accepted",
    lines: { 195: "equivalent" },
    why: {
      equivalent: "viewing the settings again each frame gives the same view",
      accepted: "freeing the wasm memory of a decoder: memory only",
    },
  },
  "app/src/points/frame.ts": {
    default: "equivalent",
    why: { equivalent: "arrays that are filled by index before they are read" },
  },
  "app/src/ui/format.ts": {
    default: "equivalent",
    why: {
      equivalent:
        "a minus sign can only be the first character, with or without `^`",
    },
  },
  "app/src/viewer/appearance/colours.ts": {
    default: "message or data",
    why: {
      "message or data":
        "class names and colours of the palette: a test of each would copy the data",
    },
  },
  "app/src/viewer/appearance/pointDiscs.ts": {
    default: "equivalent",
    why: {
      equivalent: "subtracting half always gives the same rest on that side",
    },
  },
  "app/src/viewer/appearance/surfaceDensity.ts": {
    default: "equivalent",
    why: {
      equivalent:
        "loops one step past the end of typed arrays, or into bytes that a later copy overwrites",
    },
  },
  "app/src/viewer/camera/cameraMotion.ts": {
    default: "accepted",
    why: {
      accepted:
        "ties on equal numbers, and a threshold of 1e-6 that no camera reaches between frames",
    },
  },
  "app/src/viewer/camera/flight.ts": {
    default: "accepted",
    lines: { 38: "equivalent" },
    why: {
      equivalent: "a `[0, 0]` that is never read on a straight flight",
      accepted: "ties on equal numbers",
    },
  },
  "app/src/viewer/camera/framing.ts": {
    default: "equivalent",
    lines: { 67: "accepted", 157: "accepted", 158: "accepted" },
    why: {
      equivalent:
        "points in a line, where the determinant's guard and 0/0 give the same flat result, and a sum that is centred anyway",
      accepted: "ties on equal numbers",
    },
  },
  "app/src/viewer/camera/navigation.ts": {
    default: "browser only",
    lines: {
      475: "equivalent",
      476: "equivalent",
      484: "equivalent",
      485: "equivalent",
      486: "equivalent",
    },
    why: {
      equivalent:
        "the guards of a pick and of its timer back each other: either one alone stops a second answer",
      "browser only":
        "the keys of the keyboard, read only by the `Navigation` class on a page",
    },
  },
  "app/src/viewer/camera/stillness.ts": {
    default: "accepted",
    why: {
      accepted:
        "an angle or a distance exactly at the limit, which a real camera does not produce",
    },
  },
  "app/src/viewer/cloudOverview.ts": {
    default: "accepted",
    lines: { 48: "equivalent", 113: "equivalent" },
    why: {
      equivalent:
        "growing a scratch buffer that is large enough anyway, and a loop past the end of a typed array",
      accepted:
        "points exactly on a bound, and the bounds of the selection loop",
    },
  },
  "app/src/viewer/gpu/drawnTable.ts": {
    default: "equivalent",
    why: {
      equivalent:
        "a first value that is replaced, and a ninth octant that does not exist",
    },
  },
  "app/src/viewer/gpu/gpuDrawing.ts": {
    default: "equivalent",
    lines: {
      48: "accepted",
      50: "accepted",
      150: "accepted",
      185: "accepted",
      265: "accepted",
    },
    why: {
      equivalent:
        "first values that the first view replaces, a round that is only compared for equality, a sixteenth element that does not exist, and an `isShown` that is true or false for every node alike",
      accepted:
        "the first values of `isListed` and `isInOrder`, releasing dropped nodes (memory only), and the bytes of a sample, which in the unit tests has no points",
    },
  },
  "app/src/viewer/gpu/gpuPace.ts": {
    default: "accepted",
    lines: { 137: "equivalent" },
    lineMutators: { "137:UpdateOperator": "accepted" },
    why: {
      equivalent: "the insertion sort's bounds and its order among equal costs",
      accepted:
        "ties on equal numbers, bookkeeping that shows only when the picture at rest changes while the moving one does not, and one step of the insertion sort run the other way, which no test shows and is not proven equivalent",
    },
  },
  "app/src/viewer/gpu/gpuPoints.ts": {
    default: "equivalent",
    lines: { 143: "accepted" },
    why: {
      equivalent:
        "loops and guards one step past the end, where the next page is undefined",
      accepted:
        "the count of a run of pages when it starts at the first: untested edge",
    },
  },
  "app/src/viewer/gpu/gpuRenderer.ts": {
    default: "browser only",
    why: {
      "browser only":
        "the size of the view's buffer, which only a WebGPU device reads",
    },
  },
  "app/src/viewer/nodes/nodeChooser.ts": {
    default: "accepted",
    lines: {
      45: "equivalent",
      115: "equivalent",
      121: "equivalent",
      122: "equivalent",
    },
    lineMutators: { "120:EqualityOperator:a >= 0": "equivalent" },
    why: {
      equivalent:
        "a first value that is replaced, a seventh plane that does not exist, and a sign test of a factor that is then multiplied by 0",
      accepted:
        "the order of the heap among nodes of equal size, its bounds, the `used` count (memory only), and boxes exactly on a plane",
    },
  },
  "app/src/viewer/nodes/decoderPool.ts": {
    default: "accepted",
    why: {
      accepted:
        "forgetting how to give up a decode that has ended: memory only, the next decode on that worker replaces it",
    },
  },
  "app/src/viewer/nodes/nodeGeometry.ts": {
    default: "equivalent",
    why: { equivalent: "a loop one step past the end of a typed array" },
  },
  "app/src/viewer/nodes/nodeLoader.ts": {
    default: "accepted",
    lines: { 63: "equivalent", 64: "equivalent", 148: "equivalent" },
    why: {
      equivalent:
        "first values that are replaced, and an early return that would go on with no nodes",
      accepted:
        "releasing dropped nodes (memory only), a tie between two ways that left at once, and a guard that needs one node read twice",
    },
  },
  "app/src/viewer/nodes/nodeMemory.ts": {
    default: "equivalent",
    lines: { 111: "accepted" },
    why: {
      equivalent:
        "a first value that is replaced, and a round that is only compared for equality",
      accepted: "releasing dropped nodes: memory only",
    },
  },
  "app/src/viewer/octreeFiles.ts": {
    default: "equivalent",
    lines: { 129: "message or data" },
    why: {
      equivalent: "the body of a response that has one",
      "message or data": "the text of an error message",
    },
  },
  "app/src/viewer/picking/exactPoint.ts": {
    default: "equivalent",
    why: { equivalent: "one more point, which always lies outside the box" },
  },
  "app/src/viewer/picking/nearRay.ts": {
    default: "equivalent",
    why: {
      equivalent:
        "a fourth axis that repeats the third, and a guard whose infinities give the same answer",
    },
  },
  "app/src/viewer/picking/pickPoint.ts": {
    default: "equivalent",
    why: {
      equivalent:
        "a first value that is replaced, and two early skips that only save time",
    },
  },
  "app/src/viewer/quality.ts": {
    default: "accepted",
    lines: { 129: "equivalent" },
    lineMutators: {
      "135:ConditionalExpression": "equivalent",
      "135:EqualityOperator:resolution <= 1": "equivalent",
    },
    why: {
      equivalent:
        "the factor of a full or a reduced resolution is 1 at a resolution of 1",
      accepted:
        "ties on equal numbers and on `now`, and a coarser step that a recent failure always blocks",
    },
  },
};

const kindOf = (review, mutant) => {
  const line = mutant.location.start.line;
  const extra = review.lineMutators ?? {};
  const keyed =
    extra[`${line}:${mutant.mutatorName}:${mutant.replacement}`] ??
    extra[`${line}:${mutant.mutatorName}`];
  return keyed ?? review.lines?.[line] ?? review.default;
};

const rows = [];
const totals = Object.fromEntries(KINDS.map((kind) => [kind, 0]));
for (const [file, { mutants }] of Object.entries(report.files).sort()) {
  const survived = mutants.filter(({ status }) => status === "Survived");
  if (survived.length === 0) continue;
  const review = REVIEW[file];
  if (!review) throw new Error(`No review for ${file}`);
  const counts = Object.fromEntries(KINDS.map((kind) => [kind, 0]));
  for (const mutant of survived) counts[kindOf(review, mutant)]++;
  for (const kind of KINDS) {
    totals[kind] += counts[kind];
    if (counts[kind] > 0 && !review.why[kind])
      throw new Error(`No reason for ${kind} in ${file}`);
  }
  rows.push({ file, survived: survived.length, counts, review });
}

const total = rows.reduce((sum, { survived }) => sum + survived, 0);
const lines = [
  "# Mutants that survive",
  "",
  `Written from the report of \`npm run test:mutation\` on 12 December 2026: ${total} mutants that no unit test notices. The review gives each file one kind for its survivors, with exceptions for some lines (or for one mutator on a line), and a reason for each kind; it is not a verdict on each mutant one by one. Kinds: **equivalent** (no behaviour differs), **message or data** (only the text of a message, or a value in a table of data), **browser only** (reached only with a worker, WebGPU, the DOM or private fields, which the e2e tests cover), **accepted** (behaviour differs, but only on a tie of equal numbers, in timing, in memory, or on an edge kept untested on purpose).`,
  "",
  `In all: ${KINDS.map((kind) => `${totals[kind]} ${kind}`).join(", ")}.`,
  "",
  "A change that makes a new mutant survive needs a test, or a line in the review of `scripts/mutation-survivors.mjs`, which writes this file.",
  "",
  "| File | Survive | Equivalent | Message or data | Browser only | Accepted |",
  "| --- | ---: | ---: | ---: | ---: | ---: |",
  ...rows.map(
    ({ file, survived, counts }) =>
      `| \`${file}\` | ${survived} | ${KINDS.map((kind) => counts[kind] || "").join(" | ")} |`,
  ),
  "",
  "## Why, file by file",
  "",
  ...rows.flatMap(({ file, counts, review }) => [
    `- \`${file}\`:`,
    ...KINDS.filter((kind) => counts[kind] > 0).map(
      (kind) => `  - ${kind} (${counts[kind]}): ${review.why[kind]}.`,
    ),
  ]),
  "",
];
writeFileSync(outPath, lines.join("\n"));
console.log(total, totals);
