// Converts a LAS or LAZ file in Chrome with each way to store the points, in turns, and says how long it takes and how large the octree is.
//
//   npm run build && scripts/make-large-cloud.sh DIRECTORY
//   node scripts/billion/encodings.mjs DIRECTORY/midtown-1.laz [ROUNDS] [COORDINATE STEP]
//
// The table has the shortest time of each. The storage needs room for one octree and the temporary files.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  launchChrome,
  openHarness,
  startHarnessServer,
} from "../convertInChrome.mjs";

const [file, rounds = "3", step = "0"] = process.argv.slice(2);
if (!file)
  throw new Error("usage: encodings.mjs FILE.laz [ROUNDS] [COORDINATE STEP]");
const variants = ["brotli", "meshopt", "none"].map((encoding) => ({
  encoding,
}));
if (Number(step) > 0)
  variants.push(
    ...["brotli", "meshopt"].map((encoding) => ({
      encoding,
      coordinateStep: Number(step),
    })),
  );

const port = 4191;
const profile = mkdtempSync(join(tmpdir(), "encodings-"));
const server = await startHarnessServer(port);
try {
  const context = await launchChrome(profile);
  const page = await openHarness(context, { port, file });
  const results = variants.map(() => ({ seconds: [], bytes: 0, points: 0 }));
  for (let round = 0; round < Number(rounds); round++) {
    for (const [i, options] of variants.entries()) {
      const result = await page.evaluate(async (given) => {
        const converted = await harness.convert(
          document.querySelector("#source").files[0],
          given,
        );
        if (!converted.error) await harness.library.deleteOctree(converted.id);
        return converted;
      }, options);
      if (result.error) throw new Error(result.error);
      results[i].seconds.push(result.ms / 1000);
      results[i].bytes = result.files.find(
        ({ path }) => path === "octree.bin",
      ).size;
      results[i].points = result.points;
      console.log(
        JSON.stringify(options),
        `${(result.ms / 1000).toFixed(1)} s`,
      );
    }
  }
  console.table(
    results.map(({ seconds, bytes, points }, i) => ({
      ...variants[i],
      seconds: Math.min(...seconds).toFixed(1),
      "M points/s": (points / Math.min(...seconds) / 1e6).toFixed(2),
      "bytes/point": (bytes / points).toFixed(2),
      MB: Math.round(bytes / 1e6),
    })),
  );
  await context.close();
} finally {
  server.kill();
  rmSync(profile, { recursive: true, force: true });
}
