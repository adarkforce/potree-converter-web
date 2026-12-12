import { appendFileSync, writeFileSync } from "node:fs";
import { makeLas } from "../harness/las.js";
import { ENGINE_WARNING } from "../engine.js";
import { expect, test } from "./harness.js";

/** A bad file must end in a clear message within seconds, never in a page that waits forever. */
const LIMIT_MS = 15_000;

test("a file that is not LAS is refused as not LAS", async ({ lab }) => {
  const result = await lab.evaluate(() =>
    harness.convert(new File(["x".repeat(4000)], "notes.las")),
  );
  expect(result).toMatchObject({
    name: "UnsupportedFileError",
    code: "not-las",
    error: "This is not a LAS or LAZ file.",
  });
});

test("a LAS file cut short says how many of the points announced it holds", async ({
  lab,
}) => {
  const result = await lab.evaluate(() => {
    const HEADER_BYTES = 227;
    const RECORD_BYTES = 34;
    const las = harness.makeLas({ points: 1000 });
    return harness.convert(
      new File([las.slice(0, HEADER_BYTES + RECORD_BYTES * 400)], "cut.las"),
    );
  });
  expect(result.error).toBe(
    "This file is incomplete: its header announces 1,000 points, but it holds only 400.",
  );
});

test("a LAZ file cut short fails within seconds as damaged", async ({
  lab,
}) => {
  const result = await lab.evaluate(async () => {
    const whole = await harness.fetchFile("/e2e/fixtures/format3.laz");
    return harness.convert(
      new File([whole.slice(0, Math.floor(whole.size / 2))], "cut.laz"),
    );
  });
  expect(result.error).toContain(
    "Could not read cut.laz: the file is damaged or incomplete",
  );
  expect(result.ms).toBeLessThan(LIMIT_MS);
});

test("a point beyond the header's box on a short axis, too far for 31 bits, is reported and not wrapped", async ({
  lab,
}) => {
  // 4,000 km wide on x, 10 m on y in the header: y keeps its step of 1 mm, and a point 2,200 km up y is
  // inside the cube but more than 2^31 steps from the corner.
  const result = await lab.evaluate(() => {
    const las = harness.lasFromPoints(
      [
        [-2e6, -2e6, 0, 1, 2, 3],
        [2e6, -2e6 + 10, 0, 1, 2, 3],
        [0, 2e5, 0, 1, 2, 3],
      ],
      [0, 0, 0],
    );
    const HEADER_MAX_Y = 195;
    new DataView(las).setFloat64(HEADER_MAX_Y, -2e6 + 10, true);
    return harness.convert(new File([las], "far.las"));
  });
  expect(result.error).toContain(
    "lies outside the bounding box written in the header",
  );
});

test("a header whose box leaves points out fails within seconds", async ({
  lab,
}) => {
  const result = await lab.evaluate(() =>
    harness.convert(
      new File([harness.makeLas({ points: 5000, box: 2 })], "box.las"),
    ),
  );
  expect(result.error).toContain(
    "lies outside the bounding box written in the header",
  );
  expect(result.ms).toBeLessThan(LIMIT_MS);
});

test("a file that changes while it is converted is refused, or read as it was", async ({
  lab,
  browserName,
}, info) => {
  const path = info.outputPath("changing.las");
  writeFileSync(path, Buffer.from(makeLas({ points: 3_000_000 })));
  await lab.evaluate(() =>
    document.body.append(
      Object.assign(document.createElement("input"), { type: "file" }),
    ),
  );
  await lab.setInputFiles("input", path);
  const conversion = lab.evaluate(() =>
    harness.convert(document.querySelector("input")!.files![0]!),
  );
  await lab.waitForFunction(
    () => harness.log.some((line) => line.includes("COUNTING")),
    undefined,
    { polling: 5 },
  );
  appendFileSync(path, "x");
  // Firefox goes on reading a file that changed after it was chosen; the byte added lies after the points.
  if (browserName === "firefox")
    expect(await conversion).toMatchObject({ points: 3_000_000 });
  // Playwright's line to WebKit answers seconds late while the converter works (6 December 2026): with eleven threads the
  // file is often read to its end before the change is made. Either it noticed, or it had read the file as it was.
  else if (browserName === "webkit")
    expect([3_000_000, "UnsupportedFileError"]).toContain(
      (await conversion).points ?? (await conversion).name,
    );
  else
    expect(await conversion).toMatchObject({
      name: "UnsupportedFileError",
      code: "file-unreadable",
      error:
        "The file has changed, or cannot be read any more. Choose it again.",
    });
  expect((await conversion).ms).toBeLessThan(LIMIT_MS);
});

test("the next file converts after a failure", async ({ lab }) => {
  const [bad, good] = await lab.evaluate(async () => [
    await harness.convert(
      new File([harness.makeLas({ points: 5000, box: 2 })], "box.las"),
    ),
    await harness.convert(
      new File([harness.makeLas({ points: 5000 })], "good.las"),
    ),
  ]);
  expect(bad?.error).toContain(
    "lies outside the bounding box written in the header",
  );
  expect(good).toMatchObject({ points: 5000 });
});

test("a wrong wasmUrl fails with a message that names it", async ({ lab }) => {
  const error = await lab.evaluate(async () => {
    const converter = new harness.library.PotreeConverter({
      wasmUrl: "/nowhere/",
    });
    return converter
      .convert(new File([harness.makeLas({ points: 10 })], "a.las"))
      .then(
        () => "",
        (reason: Error) => reason.message,
      );
  });
  expect(error).toContain("/nowhere/");
});

test("a slow connection: the download may take longer than a start", async ({
  lab,
}) => {
  test.slow();
  await lab.route("**/potree_converter.wasm", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 15_000));
    await route.continue();
  });
  const result = await lab.evaluate(() =>
    harness.convert(new File([harness.makeLas({ points: 1000 })], "a.las")),
  );
  expect(result).toMatchObject({ points: 1000 });
  expect(result.ms).toBeGreaterThan(15_000);
  expect(await lab.evaluate(() => harness.log.join())).not.toContain(
    "trying again",
  );
});

test("a page whose security policy allows only its own files converts", async ({
  lab,
}) => {
  await lab.route("**/harness/index.html", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        "Content-Security-Policy":
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'",
      },
    });
  });
  await lab.reload();
  await lab.waitForSelector("html[data-ready]");
  expect(
    await lab.evaluate(() =>
      harness.convert(new File([harness.makeLas({ points: 1000 })], "a.las")),
    ),
  ).toMatchObject({ points: 1000 });
});

test("storage that fills up while the octree is written ends the conversion as full", async ({
  lab,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "Only Chrome's DevTools protocol can lower a page's quota while it runs.",
  );
  const session = await lab.context().newCDPSession(lab);
  const origin = new URL(lab.url()).origin;
  const conversion = lab.evaluate(() =>
    harness.converter
      .convert(new File([harness.makeLas({ points: 1_500_000 })], "big.las"), {
        outOfCore: true,
        onProgress: ({ progress }) => {
          document.documentElement.dataset.progress = String(progress);
        },
      })
      .then(
        () => "",
        (reason: Error) => reason.message,
      ),
  );
  await lab.waitForFunction(
    () => Number(document.documentElement.dataset.progress) > 0.2,
  );
  await session.send("Storage.overrideQuotaForOrigin", {
    origin,
    quotaSize: 1_000_000,
  });
  expect(await conversion).toMatch(/storage is full/);
  await session.send("Storage.overrideQuotaForOrigin", { origin });
});

test("a cloud without any extent is refused, saying why", async ({ lab }) => {
  const result = await lab.evaluate(() =>
    harness.convert(
      new File([harness.lasFromPoints([[1, 2, 3, 255, 0, 0]])], "one.las"),
    ),
  );
  expect(result.error).toMatch(
    /has no size\. Either all its points are in the same place, or the header is wrong/,
  );
});

test("what the converter prints goes to onLog, not to the console", async ({
  lab,
}) => {
  const printed: string[] = [];
  // Firefox's own warning about how the module was compiled, once for each thread: the converter does not print it.
  lab.on("console", (message) => {
    if (!ENGINE_WARNING.test(message.text())) printed.push(message.text());
  });
  const log = await lab.evaluate(async () => {
    await harness.convert(
      new File([harness.makeLas({ points: 20_000 })], "a.las"),
    );
    return harness.log;
  });
  expect(log.join("\n")).toContain("INDEXING");
  expect(printed).toEqual([]);
});
