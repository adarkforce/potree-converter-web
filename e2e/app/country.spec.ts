import { readFileSync } from "node:fs";
import type { Page, Route } from "@playwright/test";
import { expect, test } from "./app.js";

type Triple = readonly [number, number, number];
type Place = { readonly offset: bigint; readonly size: bigint };
type Frame = {
  readonly start: Triple;
  readonly step: Triple;
  readonly numbers: Float64Array;
};
type Files = {
  read(
    file: "hierarchy.bin",
    place: Place,
    signal: AbortSignal,
  ): Promise<ArrayBuffer>;
  points(
    place: Place,
    frame: Frame,
    forWebGL: boolean,
    signal: AbortSignal,
    hasCome: () => void,
  ): Promise<
    readonly { readonly points: number; readonly words: Uint32Array }[]
  >;
};
type Shown = {
  readonly open: {
    readonly drawn: readonly {
      readonly level: number;
      readonly numPoints: number;
    }[];
  };
};

const read = (path: string) =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url));

/** A small country in place of a real one. */
type Fixture = {
  readonly id: string;
  readonly list: Buffer;
  readonly corner: Triple;
  readonly expected: object;
  file(name: string): Buffer;
};
function fixture(id: string, folder: string): Fixture {
  const list = read(`${folder}/list.bin`);
  const header = JSON.parse(
    list.subarray(4, 4 + list.readUInt32LE(0)).toString(),
  ) as {
    corner: Triple;
    names: string | string[];
    overview: { file: string };
  };
  // The servers are asked for the last part of an address.
  const paths = new Map(
    [
      ...(typeof header.names === "string" ? [] : header.names),
      header.overview.file,
    ].map((path) => [path.split("/").at(-1)!, path]),
  );
  return {
    id,
    list,
    corner: header.corner,
    expected: JSON.parse(read(`${folder}/expected.json`).toString()) as object,
    file: (name) => read(`${folder}/${paths.get(name) ?? `copc/${name}`}`),
  };
}
/** Eight fields, in millimetres from 0 as the Netherlands. */
const NETHERLANDS = fixture("netherlands", "country");
/** Eight fields 6,000 km north, in files with 16 extra bytes a point and millimetres from 5,000 km, and an overview with colours and centimetres from 0, as Denmark. */
const DENMARK = fixture("denmark", "country-offset");

const HOSTS = [".", ".dualstack.", "-"].flatMap((way) => [
  `https://open-lidar-data.s3${way}eu-central-1.amazonaws.com/`,
  `https://s3${way}eu-central-1.amazonaws.com/open-lidar-data/`,
]);
/** AWS's older names, which it could stop answering at any time. */
const OLDER = HOSTS.filter((host) => host.includes("s3-"));

/** The country's list, with its files on these hosts, in this order. */
function listOn({ list }: Fixture, hosts: readonly string[]): Buffer {
  const length = list.readUInt32LE(0);
  const header = JSON.parse(list.subarray(4, 4 + length).toString()) as object;
  const folders = hosts.map((host) => `${host}fields/`);
  const text = Buffer.from(JSON.stringify({ ...header, folders }));
  const padded = Buffer.concat([text, Buffer.alloc(-text.length & 3, " ")]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(padded.length);
  return Buffer.concat([size, padded, list.subarray(4 + length)]);
}

/** The page asks for a country, and gets the fixture's eight fields instead. */
async function open(
  page: Page,
  answer: (route: Route, name: string) => Promise<void> = (route, name) =>
    serve(route, NETHERLANDS.file(name)),
  hosts = HOSTS,
  country = NETHERLANDS,
): Promise<void> {
  await page.route(`**/countries/${country.id}.bin`, (route) =>
    route.fulfill({ body: listOn(country, hosts) }),
  );
  for (const host of HOSTS)
    await page.route(`${host}**`, (route) =>
      answer(route, route.request().url().split("/").at(-1)!),
    );
  await page.goto(`/?country=${country.id}`);
}

async function serve(
  route: Route,
  file: Buffer,
  cors: Record<string, string> = { "access-control-allow-origin": "*" },
): Promise<void> {
  const [from, to] = route
    .request()
    .headers()
    ["range"]!.slice("bytes=".length)
    .split("-")
    .map(Number) as [number, number];
  const body = file.subarray(from, to + 1);
  await route.fulfill({
    status: 206,
    body,
    headers: {
      ...cors,
      "content-range": `bytes ${from}-${from + body.length - 1}/${file.length}`,
    },
  });
}

const flyTo = (page: Page, metres: number, place: Triple = [1_060, 2_070, 1]) =>
  page.evaluate(
    ([to, size]) =>
      (
        window as unknown as {
          viewer: { flyTo(at: readonly number[], metres: number): void };
        }
      ).viewer.flyTo(to, size),
    [place, metres] as const,
  );

/** The level of the finest node on screen. */
const deepestDrawn = (page: Page) =>
  page.evaluate(() =>
    Math.max(
      ...(
        window as unknown as { viewer: { shown: Shown } }
      ).viewer.shown.open.drawn.map(({ level }) => level),
    ),
  );

for (const country of [NETHERLANDS, DENMARK])
  test(`every point of the files is in the country once, with its attributes: ${country.id}`, async ({
    app,
  }) => {
    await open(
      app.page,
      (route, name) => serve(route, country.file(name)),
      HOSTS,
      country,
    );
    await app.settled();
    const found = await app.page.evaluate(async (corner) => {
      const { files } = (window as unknown as { viewer: { files: Files } })
        .viewer;
      const { signal } = new AbortController();
      const sums = {
        overview: { points: 0, sum: 0n, squares: 0n },
        files: { points: 0, sum: 0n, squares: 0n },
      };
      let deepest = 0;
      // Thousandths from the corner of the whole country, which is small: nothing is rounded.
      const first = corner.map((value) => value * 1000);
      const frame: Frame = {
        start: [0, 0, 0],
        step: [0.001, 0.001, 0.001],
        numbers: new Float64Array([
          1,
          1,
          1,
          ...first.map((value) => -value),
          0,
          0,
          0,
          0,
          0,
          0,
        ]),
      };
      const add = (into: typeof sums.files, words: Uint32Array) => {
        for (let at = 0; at < words.length; at += 3) {
          const [low, high, other] = [
            words[at]!,
            words[at + 1]!,
            words[at + 2]!,
          ];
          const steps = [
            low & 0x1fffff,
            (low >>> 21) | ((high & 0x3ff) << 11),
            high >>> 10,
          ];
          const values = [
            ...steps.map((value, axis) => value + first[axis]!),
            other & 0xffff,
            (other >>> 24) & 15,
            other >>> 28,
            (other >>> 16) & 255,
          ];
          const mixed = values.reduce(
            (sum, value) =>
              ((sum ^ (BigInt(value) & 0xffffffffn)) * 0x9e3779b1n) %
              4_294_967_291n,
            0n,
          );
          into.points++;
          into.sum += mixed;
          into.squares += (mixed % 65_521n) ** 2n;
        }
      };
      const visit = async (offset: bigint, level: number): Promise<void> => {
        const records = new DataView(
          await files.read("hierarchy.bin", { offset, size: 1n }, signal),
        );
        if (records.getBigInt64(14, true) > 0n) {
          deepest = Math.max(deepest, level);
          for (const { words } of await files.points(
            { offset, size: 1n },
            frame,
            false,
            signal,
            () => {},
          ))
            add(level < 2 ? sums.overview : sums.files, words);
        }
        for (let record = 22; record < records.byteLength; record += 22)
          await visit(records.getBigInt64(record + 6, true), level + 1);
      };
      await visit(0n, 0);
      const plain = ({ points, sum, squares }: typeof sums.files) => ({
        points,
        sum: Number(sum),
        squares: Number(squares),
      });
      return {
        overview: plain(sums.overview),
        files: plain(sums.files),
        deepest,
      };
    }, country.corner);
    expect(found).toEqual({ ...country.expected, deepest: 3 });
  });

test("a country is shown from afar and from close by, and ends with the next cloud", async ({
  app,
}) => {
  await open(app.page);
  await app.settled();
  await expect(app.page.locator("#country h2")).toHaveText("The Netherlands");
  expect((await app.picture()).covered).toBeGreaterThan(0.1);
  await flyTo(app.page, 30);
  await app.page.waitForTimeout(500);
  await app.settled();
  expect(await deepestDrawn(app.page)).toBe(3);
  expect(
    app.page.workers().some((worker) => worker.url().includes("copc")),
  ).toBe(true);
  await app.page.locator("#show-samples").click();
  await expect(app.page.locator("#country")).toBeHidden();
  await expect
    .poll(
      () =>
        app.page.workers().filter((worker) => worker.url().includes("copc"))
          .length,
    )
    .toBe(0);
});

test("a country with an offset, extra bytes and an overview in colours is shown from afar and from close by", async ({
  app,
}) => {
  await open(
    app.page,
    (route, name) => serve(route, DENMARK.file(name)),
    HOSTS,
    DENMARK,
  );
  await app.settled();
  await expect(app.page.locator("#country h2")).toHaveText("Denmark");
  expect((await app.picture()).covered).toBeGreaterThan(0.1);
  await flyTo(app.page, 30, [1_060, 6_002_070, 1]);
  await app.page.waitForTimeout(500);
  await app.settled();
  expect(await deepestDrawn(app.page)).toBe(3);
  expect((await app.picture()).covered).toBeGreaterThan(0.1);
});

test("the WebGL shader finds the finest node drawn at each point, also across files", async ({
  app,
  webgl,
}) => {
  test.skip(
    !webgl,
    "WebGPU has a table of its own: see app/test/drawnTable.test.ts",
  );
  await open(app.page);
  await app.settled();
  await flyTo(app.page, 600);
  await app.page.waitForTimeout(500);
  await app.settled();
  const found = await app.page.evaluate(() => {
    type Drawn = {
      readonly name: string;
      readonly level: number;
      readonly sceneNode: {
        readonly geometry: {
          getAttribute(name: "position"): { readonly array: Float32Array };
        };
      };
    };
    type Material = {
      readonly octreeSize: number;
      readonly visibleNodesTexture: {
        readonly image: { readonly data: Uint8Array };
      };
      readonly visibleNodeTextureOffsets: Map<string, number>;
    };
    const { cloud } = (
      window as unknown as {
        viewer: {
          shown: {
            open: {
              cloud: { visibleNodes: readonly Drawn[]; material: Material };
            };
          };
        };
      }
    ).viewer.shown.open;
    const {
      octreeSize,
      visibleNodesTexture: {
        image: { data },
      },
      visibleNodeTextureOffsets: places,
    } = cloud.material;
    const drawn = new Set(cloud.visibleNodes.map(({ name }) => name));
    const childAt = (at: readonly number[], half: number) =>
      at.reduce((child, value) => child * 2 + (value >= half ? 1 : 0), 0);
    const inChild = (at: readonly number[], half: number) =>
      at.map((value) => (value >= half ? value - half : value));
    const onesBelow = (mask: number, child: number) =>
      [...(mask & ((1 << child) - 1)).toString(2)].filter((bit) => bit === "1")
        .length;
    let points = 0,
      finer = 0,
      wrong = 0;
    for (const { name, level, sceneNode } of cloud.visibleNodes) {
      const { array } = sceneNode.geometry.getAttribute("position");
      for (let i = 0; i < array.length; i += 3 * 7) {
        const start = [array[i]!, array[i + 1]!, array[i + 2]!];
        // What getLOD() does in potree-core's shader: from texel to texel, as far as the masks lead.
        let texel = places.get(name)!;
        for (
          let half = octreeSize / 2 ** (level + 1), at = start;
          ;
          at = inChild(at, half), half /= 2
        ) {
          const child = childAt(at, half);
          const mask = data[texel * 4]!;
          if (((mask >> child) & 1) === 0) break;
          texel +=
            data[texel * 4 + 1]! * 256 +
            data[texel * 4 + 2]! +
            onesBelow(mask, child);
        }
        let finest = name;
        for (
          let half = octreeSize / 2 ** (level + 1), at = start;
          drawn.has(finest + childAt(at, half));
          at = inChild(at, half), half /= 2
        )
          finest += childAt(at, half);
        points++;
        if (finest !== name) finer++;
        if (places.get(finest) !== texel) wrong++;
      }
    }
    const withoutParent = [...drawn].filter(
      (name) => name.length > 1 && !drawn.has(name.slice(0, -1)),
    ).length;
    return { points, finer, wrong, withoutParent };
  });
  expect(found.points).toBeGreaterThan(1_000);
  expect(found.finer).toBeGreaterThan(100);
  expect(found).toMatchObject({ wrong: 0, withoutParent: 0 });
});

test("a server that fails for a while is asked again", async ({
  app,
  page,
}) => {
  // Chrome itself writes about each failed request.
  page.removeAllListeners("console");
  let failures = 4;
  await open(page, async (route, name) => {
    if (failures-- > 0)
      return route.fulfill({
        status: 503,
        headers: { "access-control-allow-origin": "*" },
      });
    return serve(route, NETHERLANDS.file(name));
  });
  await app.settled();
  expect((await app.picture()).covered).toBeGreaterThan(0.1);
});

for (const [which, hosts] of Object.entries({
  virtual: HOSTS.filter((_, i) => i % 2 === 0),
  path: HOSTS.filter((_, i) => i % 2 === 1),
})) {
  test(`what the ${which} addresses refuse comes from the others`, async ({
    app,
    page,
  }) => {
    page.removeAllListeners("console");
    let refused = 0;
    await open(page, async (route, name) => {
      if (!hosts.some((host) => route.request().url().startsWith(host)))
        return serve(route, NETHERLANDS.file(name));
      refused++;
      return route.fulfill({
        status: 403,
        headers: { "access-control-allow-origin": "*" },
      });
    });
    await app.settled();
    await flyTo(page, 600);
    await page.waitForTimeout(500);
    await app.settled();
    expect(refused).toBeGreaterThan(0);
    await expect(page.locator("#points-shown")).toHaveText(
      /^[1-9][\d,]* points shown$/,
    );
  });
}

const failures = {
  "does not answer": () => new Promise<void>(() => {}),
  "cannot be reached": (route: Route) => route.abort("connectionrefused"),
  // Chrome reads an answer that Playwright makes up without the header: one meant for another site is refused, as a real one without it.
  "answers without CORS": (route: Route, name: string) =>
    serve(route, NETHERLANDS.file(name), {
      "access-control-allow-origin": "https://example.org",
    }),
};
for (const [how, fail] of Object.entries(failures)) {
  test(`where AWS's older names ${how}, the others are asked`, async ({
    app,
    page,
    browserName,
  }) => {
    // Open: in Playwright's WebKit the first picture comes, but after the flight nothing more arrives. Ruled out on
    // 6 December 2026: fetch's abort and AbortSignal.any, from the page and a worker, 20 requests at once to a silent host.
    test.fixme(
      browserName === "webkit" && how === "does not answer",
      "WebKit stops loading behind hosts that never answer: cause not yet found.",
    );
    page.removeAllListeners("console");
    // Playwright's WebKit reports each refused request as an error of the page, though the page catches it (checked on 6 December 2026).
    if (browserName === "webkit") page.removeAllListeners("pageerror");
    let failed = 0;
    await open(
      page,
      async (route, name) => {
        if (!OLDER.some((host) => route.request().url().startsWith(host)))
          return serve(route, NETHERLANDS.file(name));
        failed++;
        return fail(route, name);
      },
      // First in the list, where most parts are asked for first.
      [...OLDER, ...HOSTS.filter((host) => !OLDER.includes(host))],
    );
    await app.settled();
    // Close enough that the files themselves are read, and not only the overview.
    await flyTo(page, 30);
    await page.waitForTimeout(500);
    await app.settled();
    expect(failed).toBeGreaterThan(0);
    await expect(page.locator("#points-shown")).toHaveText(
      /^[1-9][\d,]* points shown$/,
    );
    expect(await deepestDrawn(page)).toBe(3);
  });
}

test("what has been downloaded is on the disk the next time", async ({
  app,
  page,
}) => {
  const downloaded = page.locator("#downloaded");
  await open(page);
  await app.settled();
  await expect(downloaded).toHaveText(/^[\d.]+ [kM]B downloaded$/);
  const before = await app.picture();
  await page.reload();
  await app.settled();
  await expect(downloaded).toBeEmpty();
  expect((await app.picture()).bytes.equals(before.bytes)).toBe(true);
});

test("a file that has been replaced since the list was made is missed aloud", async ({
  app,
  page,
}) => {
  page.removeAllListeners("console");
  const other = NETHERLANDS.file("tile_1_0.copc.laz");
  await open(page, (route, name) =>
    serve(
      route,
      name === "tile_1_0.copc.laz"
        ? Buffer.concat([other.subarray(0, 20_000), other.subarray(3_000)])
        : NETHERLANDS.file(name),
    ),
  );
  // A small picture does without this file at first, a large one does not.
  const shown = page.locator("#points-shown");
  await expect(shown).toHaveText(/^[1-9]/, { timeout: 60_000 });
  await flyTo(page, 600);
  const lacking = /^[1-9][\d,]* points shown, some parts could not be read$/;
  await expect(shown).toHaveText(lacking, { timeout: 30_000 });
  // The server answers: it is not waited for, however often this file fails.
  for (let second = 0; second < 10; second++) {
    await page.waitForTimeout(1_000);
    expect(await shown.textContent()).toMatch(lacking);
  }
  // Where the other files are, nothing is missing, and nothing waits.
  await flyTo(page, 30, [1_300, 2_150, 10]);
  await expect(shown).toHaveText(/^[1-9][\d,]* points shown$/, {
    timeout: 5_000,
  });
  await app.settled();
});

test("a damaged node is missed aloud, and the others come", async ({
  app,
  page,
}) => {
  page.removeAllListeners("console");
  // The layers in use of this file's first node, not their sizes: the decoder comes to the end of a layer too early.
  const damaged = Buffer.from(NETHERLANDS.file("tile_1_0.copc.laz")).fill(
    0xff,
    117_060 + 70,
    117_060 + 72_001,
  );
  await open(page, (route, name) =>
    serve(
      route,
      name === "tile_1_0.copc.laz" ? damaged : NETHERLANDS.file(name),
    ),
  );
  const shown = page.locator("#points-shown");
  await expect(shown).toHaveText(/^[1-9]/, { timeout: 60_000 });
  await flyTo(page, 100, [1_120, 2_050, 8]);
  await expect(shown).toHaveText(
    /^[1-9][\d,]* points shown, some parts could not be read$/,
    { timeout: 60_000 },
  );
  await flyTo(page, 30, [1_300, 2_150, 10]);
  await expect(shown).toHaveText(/^[1-9][\d,]* points shown$/, {
    timeout: 10_000,
  });
  await app.settled();
});

for (const [what, address] of [
  ["decoder", "**/points-*.wasm"],
  ["worker", "**/assets/copc.worker*.js"],
] as const) {
  test(`a ${what} that does not load at first is asked for again`, async ({
    app,
    page,
  }) => {
    page.removeAllListeners("console");
    page.removeAllListeners("pageerror");
    let asked = 0;
    await page
      .context()
      .route(address, (route) =>
        asked++ < 2 ? route.abort() : route.continue(),
      );
    await open(page);
    await app.settled();
    expect(asked).toBeGreaterThan(2);
    expect((await app.picture()).covered).toBeGreaterThan(0.1);
  });
}

test("a place chosen before the first points are there is where it goes", async ({
  app,
}) => {
  let answer = () => {};
  const chosen = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await open(app.page, async (route, name) => {
    await chosen;
    await serve(route, NETHERLANDS.file(name));
  });
  await app.page.waitForFunction(
    () => (window as unknown as { viewer?: { shown?: unknown } }).viewer?.shown,
  );
  await flyTo(app.page, 30);
  answer();
  await app.settled();
  const { off, away } = await app.page.evaluate(() => {
    type Point = {
      distanceTo(other: Point): number;
      clone(): Point;
      set(x: number, y: number, z: number): Point;
    };
    const { controls, camera, shown } = (
      window as unknown as {
        viewer: {
          controls: { target: Point };
          camera: { position: Point };
          shown: { open: { toScene(point: Point): Point } };
        };
      }
    ).viewer;
    return {
      off: controls.target.distanceTo(
        shown.open.toScene(controls.target.clone().set(1_060, 2_070, 1)),
      ),
      away: camera.position.distanceTo(controls.target),
    };
  });
  expect(off).toBeLessThan(0.1);
  expect(away).toBeCloseTo(30, 0);
});

test("a key that moves the view ends a flight", async ({ app }) => {
  await open(app.page);
  await app.settled();
  await flyTo(app.page, 2);
  const flying = () =>
    app.page.evaluate(
      () =>
        (
          window as unknown as {
            viewer: { navigation: { destination: unknown } };
          }
        ).viewer.navigation.destination !== null,
    );
  expect(await flying()).toBe(true);
  await app.page.keyboard.press("w");
  expect(await flying()).toBe(false);
});

test("a list that comes late does not take the place of what was opened meanwhile", async ({
  app,
}) => {
  let answer = () => {};
  const opened = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await app.page.route("**/countries/netherlands.bin", async (route) => {
    await opened;
    await route.fulfill({ body: listOn(NETHERLANDS, HOSTS) });
  });
  await app.page.goto("/?country=netherlands");
  await app.open("format7.las", app.fixture("format7.las"));
  await app.settled();
  const shown = await app.page.locator("#points-shown").textContent();
  const listed = app.page.waitForResponse("**/countries/netherlands.bin");
  answer();
  await listed;
  await app.page.waitForTimeout(1_000);
  await expect(app.page.locator("#country")).toBeHidden();
  await expect(app.page.locator("#points-shown")).toHaveText(shown!);
});

test("a list that does not come at first is asked for again", async ({
  app,
  page,
}) => {
  page.removeAllListeners("console");
  let asked = 0;
  await page.route("**/countries/netherlands.bin", (route) =>
    asked++ < 2
      ? route.abort("internetdisconnected")
      : route.fulfill({ body: listOn(NETHERLANDS, HOSTS) }),
  );
  for (const host of HOSTS)
    await page.route(`${host}**`, (route) =>
      serve(route, NETHERLANDS.file(route.request().url().split("/").at(-1)!)),
    );
  await page.goto("/?country=netherlands");
  await app.settled();
  expect(asked).toBe(3);
  await expect(page.locator("#country h2")).toHaveText("The Netherlands");
});

test("the first page leads to it", async ({ app }) => {
  for (const id of ["netherlands", "denmark", "switzerland"])
    await expect(app.page.locator(`[data-country=${id}]`)).toHaveAttribute(
      "href",
      `?country=${id}`,
    );
  await app.page.goto("/?country=atlantis");
  await expect(app.page.locator("#message")).toHaveText(
    "This country is not here yet.",
  );
});
