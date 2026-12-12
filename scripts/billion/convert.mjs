// Converts COPIES of a LAZ file side by side in Chrome, and says how long it took and what it used.
//
//   npm run build && scripts/make-large-cloud.sh DIRECTORY
//   node scripts/billion/convert.mjs DIRECTORY/midtown-1.laz 11 [wasm32|wasm64]
//   node scripts/billion/convert.mjs DIRECTORY/midtown-1.laz 11 --compare   # then compares every point
//   node scripts/billion/convert.mjs DIRECTORY/midtown-1.laz 11 --keep=OCTREE   # and leaves the octree there, for ?octree= of the demo
//   node scripts/billion/convert.mjs DIRECTORY/midtown-1.laz 1 --memory-limit=512   # as a device with 4 GB of memory converts
//
// 11 copies are 1,049,950,000 points. It needs clang++, and a disk with 12 GB free. The memory is macOS's figure.
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  launchChrome,
  openHarness,
  startHarnessServer,
} from "../convertInChrome.mjs";

const [file, copiesText = "11", ...flags] = process.argv.slice(2);
if (!file)
  throw new Error(
    "usage: convert.mjs FILE.laz [COPIES] [wasm32|wasm64] [--compare]",
  );
const copies = Number(copiesText);
const keep = flags
  .find((flag) => flag.startsWith("--keep="))
  ?.slice("--keep=".length);
const wasm = flags.find((flag) => flag.startsWith("wasm"));
const memoryLimitMB =
  Number(
    flags
      .find((flag) => flag.startsWith("--memory-limit="))
      ?.slice("--memory-limit=".length),
  ) || undefined;
/** In steps of the file's grid: the cloud is 580,000 wide. */
const STEP = 581_000;

const root = resolve(import.meta.dirname, "../..");
const libs = join(root, "native/third_party/PotreeConverter/Converter/libs");
const work = mkdtempSync(join(tmpdir(), "billion-"));
const port = 4190;

function compile(name, sources) {
  const cSources = sources.filter((path) => path.endsWith(".c"));
  if (cSources.length > 0)
    execFileSync(
      "clang",
      ["-O2", "-w", "-c", "-I", join(libs, "brotli/c/include"), ...cSources],
      { cwd: work, stdio: "inherit" },
    );
  const objects = cSources.map((path) =>
    join(work, basename(path).replace(/c$/, "o")),
  );
  const cppSources = sources.filter((path) => path.endsWith(".cpp"));
  const options = [
    "-std=c++20",
    "-O2",
    "-w",
    "-DLASZIPDLL_EXPORTS",
    "-DUNORDERED",
    "-DHAVE_UNORDERED_MAP=1",
    "-I",
    join(libs, "laszip"),
    "-I",
    libs,
    "-I",
    join(libs, "brotli/c/include"),
  ];
  execFileSync(
    "clang++",
    [
      ...options,
      join(import.meta.dirname, `${name}.cpp`),
      ...cppSources,
      ...objects,
      "-o",
      join(work, name),
    ],
    { stdio: "inherit" },
  );
}
const listed = (directory, pattern) =>
  readdirSync(directory)
    .filter((name) => pattern.test(name))
    .map((name) => join(directory, name));
const laszip = listed(
  join(libs, "laszip/src"),
  /^(?!laszipper|lasunzipper).*\.cpp$/,
);

function pageMemoryMB(profile) {
  const pids = execFileSync("pgrep", ["-f", "--", profile])
    .toString()
    .trim()
    .split("\n");
  const rows = execFileSync("top", [
    "-l",
    "1",
    "-stats",
    "pid,mem",
    ...pids.flatMap((pid) => ["-pid", pid]),
  ])
    .toString()
    .trim()
    .split("\n")
    .slice(-pids.length);
  const unit = { K: 1 / 1024, M: 1, G: 1024 };
  return Math.max(
    ...rows
      .map((row) => /(\d+)([KMG])/.exec(row.trim().split(/\s+/)[1]))
      .map((found) => (found ? Number(found[1]) * unit[found[2]] : 0)),
  );
}

async function convert(profile) {
  const context = await launchChrome(profile);
  const page = await openHarness(context, { port, file });
  let memory = 0;
  const watch = setInterval(() => {
    try {
      memory = Math.max(memory, pageMemoryMB(profile));
    } catch {
      // A process ended between pgrep and top.
    }
  }, 2000);
  const result = await page.evaluate(
    async (given) => {
      const { sideBySide } = await import("/scripts/billion/copies.js");
      const table = Uint8Array.from(atob(given.table), (character) =>
        character.charCodeAt(0),
      );
      const cloud = await sideBySide(
        document.querySelector("#source").files[0],
        { ...given, table },
      );
      await cloud.slice(-4).arrayBuffer(); // Chrome takes seconds to put the pieces together
      await harness.converter.checkSupport();
      let storage = 0;
      const poll = setInterval(async () => {
        storage = Math.max(storage, (await navigator.storage.estimate()).usage);
      }, 1000);
      const converted = await harness.convert(cloud, {
        ...(given.wasm ? { wasm: given.wasm } : {}),
        ...(given.memoryLimitMB ? { memoryLimitMB: given.memoryLimitMB } : {}),
      });
      clearInterval(poll);
      return {
        ...converted,
        sourceBytes: cloud.size,
        storage,
        log: harness.log.filter((line) => /wasm\d\d|Octree:/.test(line)),
      };
    },
    {
      copies,
      wasm,
      memoryLimitMB,
      step: STEP,
      sizes: JSON.parse(readFileSync(join(work, "sizes.json"), "utf8")),
      table: readFileSync(join(work, "table.bin")).toString("base64"),
    },
  );
  clearInterval(watch);
  await context.close();
  return { ...result, memory };
}

/** Chrome keeps the octree's files under numbers: they are told apart by their size. */
function takeOctree(profile, files) {
  const stored = readdirSync(join(profile, "Default/File System"), {
    recursive: true,
  }).map((name) => join(profile, "Default/File System", name));
  const sizeOf = (path) => statSync(path, { throwIfNoEntry: false })?.size; // Chrome may still be deleting the temporary files
  for (const { path, size } of files) {
    const found = stored.filter((candidate) => sizeOf(candidate) === size);
    if (found.length !== 1)
      throw new Error(`${found.length} files could be ${path}`);
    renameSync(found[0], join(work, path));
  }
}

compile(
  "chunk-table",
  listed(
    join(libs, "laszip/src"),
    /^(arithmetic\w+|integercompressor|mydefs|lasmessage)\.cpp$/,
  ),
);
execFileSync(join(work, "chunk-table"), [file, String(copies), work]);
const server = await startHarnessServer(port);
try {
  const profile = join(work, "profile");
  const result = await convert(profile);
  if (result.error) throw new Error(result.error);
  const gigabytes = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`;
  const octree = result.files.reduce((sum, { size }) => sum + size, 0);
  console.log(result.log.join("\n"));
  console.log(
    `${gigabytes(result.sourceBytes)} of LAZ in ${(result.ms / 1000).toFixed(1)} s. The page's memory at its peak: ${Math.round(result.memory)} MB. Octree: ${gigabytes(octree)}. Storage at its peak: ${gigabytes(result.storage)}.`,
  );
  if (keep || flags.includes("--compare")) takeOctree(profile, result.files);
  if (flags.includes("--compare")) {
    compile("compare", [
      ...laszip,
      ...listed(join(libs, "brotli/c/common"), /\.c$/),
      ...listed(join(libs, "brotli/c/dec"), /\.c$/),
    ]);
    execFileSync(
      join(work, "compare"),
      [file, String(copies), String(STEP), work],
      { stdio: "inherit" },
    );
  }
  if (keep) {
    mkdirSync(keep, { recursive: true });
    for (const { path } of result.files)
      renameSync(join(work, path), join(keep, path));
  }
} finally {
  server.kill();
  rmSync(work, { recursive: true, force: true });
}
