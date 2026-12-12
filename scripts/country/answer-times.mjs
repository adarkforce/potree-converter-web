// Asks a country's files for parts, as the page does: 32 at once, over all the names of its list in turn, and says
// how long each name took to begin to answer. It fails when more than LATE of the answers began after readPart.ts has
// stopped waiting (ANSWER_MS) and asked the same part from another name: a slow line costs those parts twice.
// One late answer in some hundreds was seen on good days, so the default LATE is 1%.
//
//   node scripts/country/answer-times.mjs [LIST] [REQUESTS] [LATE]
//   node scripts/country/answer-times.mjs app/public/countries/denmark.bin 2000
//
// It reads from the network, a few megabytes: it is not part of the tests. Run it before a release, and from where
// people will be (another country, a phone's line), since what S3 does depends on both.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const [
  listPath = fromRoot("app/public/countries/netherlands.bin"),
  requestsText = "600",
  lateText = "0.01",
] = process.argv.slice(2);
const AT_ONCE = 32;
const ANSWER_MS = Number(
  /const ANSWER_MS = ([\d_]+);/
    .exec(readFileSync(fromRoot("app/src/net/readPart.ts"), "utf8"))[1]
    .replaceAll("_", ""),
);

function fromRoot(path) {
  return resolve(root, path);
}

/**
 * A country's list as app/src/country/countryList.ts reads it: gzip, then four bytes with the length of a JSON
 * header, then one column of four-byte differences for each thing known of a file.
 */
function readList(path) {
  const bytes = gunzipSync(readFileSync(resolve(path)));
  const length = bytes.readUInt32LE(0);
  const header = JSON.parse(bytes.subarray(4, 4 + length).toString("utf8"));
  const columns = header.columns.map((_, i) => {
    const deltas = new Int32Array(
      bytes.buffer.slice(
        bytes.byteOffset + 4 + length + i * header.files * 4,
        bytes.byteOffset + 4 + length + (i + 1) * header.files * 4,
      ),
    );
    let value = 0;
    return Array.from(deltas, (delta) => (value += delta));
  });
  const column = (name) => columns[header.columns.indexOf(name)];
  const nameNumbers = header.columns
    .filter((name) => name.startsWith("name"))
    .map(column);
  const nameOf =
    typeof header.names === "string"
      ? (file) =>
          header.names.replace(/\{(\d+)\}/g, (_, i) =>
            String(nameNumbers[Number(i)][file]),
          )
      : (file) => header.names[file];
  const [at, atGB, size] = ["indexAt", "indexAtGB", "indexSize"].map(column);
  return {
    folders: header.folders,
    indexes: Array.from({ length: header.files }, (_, file) => ({
      name: nameOf(file),
      at: atGB[file] * 2 ** 30 + at[file],
      size: size[file],
    })),
  };
}

const list = readList(listPath);
/** Each file's index: where it is and how long. */
const indexes = list.indexes;
const times = new Map(
  list.folders.map((folder) => [
    new URL(folder).host + "/" + new URL(folder).pathname.split("/")[1],
    [],
  ]),
);
const failed = [];
let next = 0;
let seed = 11;
const random = (below) => {
  seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
  return Math.floor((seed / 2 ** 32) * below);
};

async function ask(i) {
  const folder = list.folders[i % list.folders.length];
  const part = indexes[random(indexes.length)];
  const name =
    new URL(folder).host + "/" + new URL(folder).pathname.split("/")[1];
  const started = performance.now();
  try {
    const answer = await fetch(folder + part.name, {
      headers: { range: `bytes=${part.at}-${part.at + part.size - 1}` },
      signal: AbortSignal.timeout(60_000),
    });
    times.get(name).push(performance.now() - started);
    await answer.arrayBuffer();
    if (answer.status !== 206) failed.push(`${name}: ${answer.status}`);
  } catch (error) {
    failed.push(`${name}: ${error.name}`);
  }
}

const requests = Number(requestsText);
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    while (next < requests) await ask(next++);
  }),
);

let slow = 0;
const at = (sorted, share) =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
for (const [name, measured] of times) {
  const sorted = measured.toSorted((a, b) => a - b);
  slow += sorted.filter((ms) => ms > ANSWER_MS).length;
  console.log(
    `${name}: ${sorted.length} answers, middle ${Math.round(at(sorted, 0.5))} ms, 99% within ${Math.round(at(sorted, 0.99))} ms, longest ${Math.round(sorted.at(-1))} ms`,
  );
}
console.log(
  `${failed.length} without an answer${failed.length ? `: ${[...new Set(failed)].join(", ")}` : ""}`,
);
if (slow + failed.length > requests * Number(lateText)) {
  console.error(
    `${slow} of ${requests} answers began after ${ANSWER_MS} ms, and ${failed.length} did not come: the row of docs/assumptions.md on S3 does not hold from here.`,
  );
  process.exit(1);
}
console.log(
  `${slow + failed.length} of ${requests} late or refused: no more than ${Number(lateText) * 100}%.`,
);
