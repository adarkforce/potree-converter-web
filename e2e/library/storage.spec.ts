import { expect, test } from "./harness.js";

test("a file converted before is not converted again", async ({ lab }) => {
  const [first, second] = await lab.evaluate(async () => {
    const las = harness.makeLas({ points: 30_000 });
    return [
      await harness.convert(new File([las], "a.las")),
      await harness.convert(new File([las], "renamed.las")),
    ];
  });
  expect(first?.cached).toBe(false);
  expect(second).toMatchObject({ cached: true, id: first?.id, points: 30_000 });
});

test("an octree of another build of the converter is made again", async ({
  lab,
}) => {
  const result = await lab.evaluate(async () => {
    const las = harness.makeLas({ points: 30_000 });
    const { id } = await harness.convert(new File([las], "a.las"));
    const root = await navigator.storage.getDirectory();
    const entry = await (
      await (
        await root.getDirectoryHandle("potree-converter-web")
      ).getDirectoryHandle("catalog")
    ).getFileHandle(`${id}.json`);
    const written = JSON.parse(await (await entry.getFile()).text());
    const writable = await entry.createWritable();
    await writable.write(JSON.stringify({ ...written, converter: "older" }));
    await writable.close();
    const again = await harness.convertAndCompare(
      new File([las], "a.las"),
      las,
    );
    return { ...again, stored: (await harness.library.listOctrees()).length };
  });
  expect(result).toMatchObject({ cached: false, identical: true, stored: 1 });
});

test("two tabs convert at the same time, and the file both convert is stored once", async ({
  lab,
  context,
}) => {
  const other = await context.newPage();
  await other.goto("/e2e/harness/index.html");
  await other.waitForSelector("html[data-ready]");
  // The first file of each is the same one.
  const convert = (page: typeof lab, seeds: readonly number[]) =>
    page.evaluate(async (given) => {
      const identical: boolean[] = [];
      for (const seed of given) {
        const las = harness.makeLas({ points: 200_000, seed });
        identical.push(
          (
            await harness.convertAndCompare(
              new File([las], `${seed}.las`),
              las,
              { outOfCore: true },
            )
          ).identical,
        );
      }
      return identical;
    }, seeds);
  expect(
    await Promise.all([convert(lab, [1, 2]), convert(other, [1, 3])]),
  ).toEqual([
    [true, true],
    [true, true],
  ]);
  expect(
    await lab.evaluate(
      async () => (await harness.library.listOctrees()).length,
    ),
  ).toBe(3);
});

test("two conversions asked at once both finish", async ({ lab }) => {
  const results = await lab.evaluate(() =>
    Promise.all(
      [1, 2].map((seed) => {
        const las = harness.makeLas({ points: 60_000, seed });
        return harness.convertAndCompare(new File([las], `${seed}.las`), las);
      }),
    ),
  );
  expect(results.map((result) => result.identical)).toEqual([true, true]);
});

test("only the octree is left in storage", async ({ lab }) => {
  const paths = await lab.evaluate(async () => {
    const { id } = await harness.convert(
      new File([harness.makeLas({ points: 30_000 })], "a.las"),
      { outOfCore: true },
    );
    return (await harness.storedPaths()).map((path) => path.replace(id, "ID"));
  });
  expect(paths).toEqual([
    "potree-converter-web",
    "potree-converter-web/catalog",
    "potree-converter-web/catalog/ID.json",
    "potree-converter-web/octrees",
    "potree-converter-web/octrees/ID",
    "potree-converter-web/octrees/ID/hierarchy.bin",
    "potree-converter-web/octrees/ID/metadata.json",
    "potree-converter-web/octrees/ID/octree.bin",
    "potree-converter-web/staging",
  ]);
});

test("the list shows the newest first, and a deleted octree leaves no file", async ({
  lab,
}) => {
  const steps = await lab.evaluate(async () => {
    const { library } = harness;
    const first = await harness.convert(
      new File([harness.makeLas({ points: 1000, seed: 1 })], "first.las"),
    );
    await harness.convert(
      new File([harness.makeLas({ points: 2000, seed: 2 })], "second.las"),
    );
    const names = async () =>
      (await library.listOctrees()).map((octree) => octree.sourceName);
    const before = await names();
    await library.deleteOctree(first.id);
    return {
      before,
      after: await names(),
      paths: await harness.storedPaths(),
      first: first.id,
    };
  });
  expect(steps.before).toEqual(["second.las", "first.las"]);
  expect(steps.after).toEqual(["second.las"]);
  expect(steps.paths.join()).not.toContain(steps.first);
});

test("what an interrupted conversion leaves is cleaned up, other apps' files are not", async ({
  lab,
}) => {
  const paths = await lab.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    await root.getDirectoryHandle("out", { create: true }); // another app on the same origin
    const own = await root.getDirectoryHandle("potree-converter-web", {
      create: true,
    });
    await (
      await own.getDirectoryHandle("staging", { create: true })
    ).getDirectoryHandle("dead.1234", { create: true });
    await (
      await own.getDirectoryHandle("octrees", { create: true })
    ).getDirectoryHandle("orphan", { create: true });
    await harness.convert(
      new File([harness.makeLas({ points: 1000 })], "a.las"),
    );
    return harness.storedPaths();
  });
  expect(paths).toContain("out");
  expect(paths.join()).not.toContain("dead.1234");
  expect(paths.join()).not.toContain("orphan");
});

test("a damaged octree does not keep its space", async ({ lab }) => {
  const paths = await lab.evaluate(async () => {
    const { id } = await harness.convert(
      new File([harness.makeLas({ points: 30_000 })], "a.las"),
    );
    const octrees = await (
      await (
        await navigator.storage.getDirectory()
      ).getDirectoryHandle("potree-converter-web")
    ).getDirectoryHandle("octrees");
    await (await octrees.getDirectoryHandle(id)).removeEntry("hierarchy.bin");
    await harness.convert(new File([harness.makeLas({ points: 10 })], "b.las"));
    return { damaged: id, all: (await harness.storedPaths()).join() };
  });
  expect(paths.all).not.toContain(paths.damaged);
});

test("a damaged octree is converted again", async ({ lab }) => {
  const result = await lab.evaluate(async () => {
    const las = harness.makeLas({ points: 30_000 });
    const { id } = await harness.convert(new File([las], "a.las"));
    const root = await navigator.storage.getDirectory();
    const octrees = await (
      await root.getDirectoryHandle("potree-converter-web")
    ).getDirectoryHandle("octrees");
    const writable = await (
      await (await octrees.getDirectoryHandle(id)).getFileHandle("octree.bin")
    ).createWritable();
    await writable.write("gone");
    await writable.close();
    return harness.convertAndCompare(new File([las], "a.las"), las);
  });
  expect(result).toMatchObject({ cached: false, identical: true });
});

test("aborting stops at once and leaves nothing", async ({ lab }) => {
  const outcome = await lab.evaluate(async () => {
    const controller = new AbortController();
    const file = new File([harness.makeLas({ points: 1_500_000 })], "big.las");
    let abortedAt = 0;
    const name = await harness.converter
      .convert(file, {
        outOfCore: true,
        signal: controller.signal,
        onProgress: ({ progress }) => {
          if (progress < 0.2 || abortedAt > 0) return;
          abortedAt = performance.now();
          controller.abort();
        },
      })
      .then(
        () => "finished",
        (reason: Error) => reason.name,
      );
    const waited = performance.now() - abortedAt;
    const staged = async () =>
      (await harness.storedPaths()).filter((path) =>
        path.includes("/staging/"),
      );
    for (let i = 0; i < 100 && (await staged()).length > 0; i++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    const next = await harness.convert(
      new File([harness.makeLas({ points: 1000 })], "next.las"),
    );
    return { name, waited, staged: await staged(), next: next.points };
  });
  expect(outcome).toMatchObject({ name: "AbortError", staged: [], next: 1000 });
  expect(outcome.waited).toBeLessThan(1000);
});

test("aborting a conversion that waits for its turn does not wait for it", async ({
  lab,
}) => {
  const outcome = await lab.evaluate(async () => {
    const controller = new AbortController();
    const first = harness.convert(
      new File([harness.makeLas({ points: 300_000 })], "first.las"),
    );
    const second = harness.converter.convert(
      new File([harness.makeLas({ points: 10 })], "second.las"),
      { signal: controller.signal },
    );
    const abortedAt = performance.now();
    controller.abort();
    const name = await second.then(
      () => "finished",
      (reason: Error) => reason.name,
    );
    return {
      name,
      waited: performance.now() - abortedAt,
      first: (await first).points,
      stored: (await harness.library.listOctrees()).length,
    };
  });
  expect(outcome).toMatchObject({
    name: "AbortError",
    first: 300_000,
    stored: 1,
  });
  expect(outcome.waited).toBeLessThan(100);
});

test("progress only grows, through the phases in their order", async ({
  lab,
}) => {
  const seen = await lab.evaluate(async () => {
    const steps: { phase: string; progress: number }[] = [];
    await harness.converter.convert(
      new File([harness.makeLas({ points: 1_500_000 })], "big.las"),
      {
        onProgress: (step) => steps.push(step),
      },
    );
    return steps;
  });
  const phases = [...new Set(seen.map((step) => step.phase))];
  // A fast computer is done counting before the progress is first read.
  expect(
    ["counting", "distributing", "indexing", "saving"].filter((phase) =>
      phases.includes(phase as never),
    ),
  ).toEqual(phases);
  expect(phases).toEqual(expect.arrayContaining(["indexing", "saving"]));
  const values = seen.map((step) => step.progress);
  expect(values).toEqual([...values].sort((a, b) => a - b));
  expect(values.at(-1)).toBeLessThanOrEqual(1);
});

test("the request manager serves ranges of a stored octree, and nothing else", async ({
  lab,
}) => {
  const answers = await lab.evaluate(async () => {
    const { id } = await harness.convert(
      new File([harness.makeLas({ points: 30_000 })], "a.las"),
    );
    const manager = new harness.library.OctreeRequestManager(id);
    const url = (await manager.getUrl("metadata.json")).replace(
      "/metadata.json",
      "/octree.bin",
    );
    const ranged = await manager.fetch(url, {
      headers: { Range: "bytes=100-299" },
    });
    const size = (await harness.library.openOctreeFile(id, "octree.bin")).size;
    const beyond = await manager.fetch(url, {
      headers: { Range: `bytes=${size}-${size + 10}` },
    });
    const outside = await manager
      .fetch(url.replace("octree.bin", "../catalog/x.json"))
      .then(
        () => "served",
        () => "refused",
      );
    return {
      status: ranged.status,
      bytes: (await ranged.arrayBuffer()).byteLength,
      range: ranged.headers.get("Content-Range"),
      size,
      beyond: beyond.status,
      outside,
    };
  });
  expect(answers).toMatchObject({
    status: 206,
    bytes: 200,
    range: `bytes 100-299/${answers.size}`,
    beyond: 416,
    outside: "refused",
  });
});
