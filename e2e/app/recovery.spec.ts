// What goes wrong around a cloud: the GPU, the server, the files, and what is opened in between.
import { expect, type Page } from "@playwright/test";
import { AUTOMATION_WARNING } from "../engine.js";
import { App } from "./app.js";
import { openOnSmallPhone, SMALL_PHONE, test } from "./phone.js";

test.use(SMALL_PHONE);

type Gpu = {
  readonly gpu: { readonly device: { destroy(): void } } | null;
  readonly renderer: { getContext(): WebGL2RenderingContext };
};
const loseGpu = (page: Page, back: boolean) =>
  page.evaluate(async (back) => {
    const { viewer } = window as unknown as { viewer: Gpu };
    if (viewer.gpu) return viewer.gpu.device.destroy();
    const contextLoss = viewer.renderer
      .getContext()
      .getExtension("WEBGL_lose_context")!;
    contextLoss.loseContext();
    if (!back) return;
    await new Promise((resolve) => setTimeout(resolve, 300));
    contextLoss.restoreContext();
  }, back);
const onWebGpu = async (page: Page) =>
  (await page.locator("#viewer .gpu").count()) > 0;

test("when the GPU gives up, the cloud comes back with half of everything", async ({
  page,
  endless,
}) => {
  const app = await openOnSmallPhone(
    page,
    `${endless.url}/plain/metadata.json`,
  );
  await app.settled();
  const problems: string[] = [];
  // Firefox notes the loss that the test itself causes, from Playwright's script.
  page.on("console", (entry) => {
    if (
      ["error", "warning"].includes(entry.type()) &&
      !AUTOMATION_WARNING.test(entry.text())
    )
      problems.push(entry.text());
  });
  const most = async () =>
    Number(await page.locator("#point-budget").getAttribute("max"));
  const before = { most: await most(), covered: (await app.picture()).covered };
  await loseGpu(page, true);
  await page.waitForTimeout(500);
  await app.settled();
  // With WebGPU, half would be less than any device gets.
  expect(await most()).toBe(
    (await onWebGpu(page)) ? 1.25 : Math.floor(before.most * 2) / 4,
  );
  expect((await app.picture()).covered).toBeCloseTo(before.covered, 1);
  await expect(page.locator("#message")).toBeEmpty();
  expect(problems).toEqual([]);

  // Without WebGPU, which is not tried a third time, WebGL draws.
  if (await onWebGpu(page)) {
    await loseGpu(page, true);
    await page.waitForTimeout(500);
    await app.settled();
    await expect(page.locator("#viewer .gpu")).toHaveCount(0);
    expect((await app.picture()).covered).toBeCloseTo(before.covered, 1);
  }
  await loseGpu(page, false);
  await expect(page.locator("#message")).toContainText("Reload the page", {
    timeout: 8000,
  });
});

test("a GPU that gives up again and again leaves a picture that is still good", async ({
  page,
  endless,
}) => {
  const app = await openOnSmallPhone(
    page,
    `${endless.url}/plain/metadata.json`,
  );
  await app.settled();
  const width = () =>
    app.canvas.evaluate((canvas) => (canvas as HTMLCanvasElement).width);
  const before = await width();
  for (let i = 0; i < 4; i++) {
    await loseGpu(page, true);
    await page.waitForTimeout(500);
  }
  await app.settled();
  expect(await width()).toBe(before);
  expect(Number(await page.locator("#point-budget").getAttribute("max"))).toBe(
    0.5,
  );
});

test("the GPU gives up while another cloud opens: that one is shown", async ({
  page,
  endless,
}) => {
  const app = await openOnSmallPhone(
    page,
    `${endless.url}/plain/metadata.json`,
  );
  await app.settled();
  const shown = await page.evaluate(async (url) => {
    type Files = {
      metadata(): Promise<Response>;
      read(
        file: string,
        place: { offset: bigint; size: bigint },
        signal: AbortSignal,
      ): Promise<ArrayBuffer>;
    };
    const { viewer } = window as unknown as {
      viewer: Gpu & {
        open(files: Files): Promise<unknown>;
        shown: { files: unknown } | null;
      };
    };
    const wait = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms));
    const second: Files = {
      metadata: async () => {
        await wait(800);
        return fetch(`${url}/brotli/metadata.json`);
      },
      read: async (file, { offset, size }, signal) =>
        (
          await fetch(`${url}/brotli/${file}`, {
            headers: { Range: `bytes=${offset}-${offset + size - 1n}` },
            signal,
          })
        ).arrayBuffer(),
    };
    const opened = viewer.open(second);
    await wait(100);
    if (viewer.gpu) {
      viewer.gpu.device.destroy();
      await opened;
      return viewer.shown?.files === second;
    }
    const contextLoss = viewer.renderer
      .getContext()
      .getExtension("WEBGL_lose_context")!;
    contextLoss.loseContext();
    await wait(300);
    contextLoss.restoreContext();
    await opened;
    return viewer.shown?.files === second;
  }, endless.url);
  expect(shown).toBe(true);
  await app.settled();
  expect((await app.picture()).covered).toBeGreaterThan(0.1);
});

test("another cloud is opened while the GPU comes back: that one is shown", async ({
  page,
  endless,
}) => {
  const app = await openOnSmallPhone(
    page,
    `${endless.url}/plain/metadata.json`,
  );
  await app.settled();
  test.skip(!(await onWebGpu(page)), "WebGL comes back by itself");
  await page.evaluate(() => {
    const ask = navigator.gpu.requestAdapter.bind(navigator.gpu);
    navigator.gpu.requestAdapter = async (options) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return ask(options);
    };
  });
  await loseGpu(page, true);
  await page.waitForTimeout(100);
  await app.open("cloud.laz", app.fixture("format7.laz"));
  await app.settled();
  await expect(page.locator("#viewer .gpu")).toHaveCount(1);
  expect((await app.picture()).covered).toBeGreaterThan(0.01);
});

test("a server that answers too late does not close what was opened in the meantime", async ({
  page,
  endless,
}) => {
  endless.conditions.delay = 6000;
  await page.goto(
    `/?octree=${encodeURIComponent(`${endless.url}/plain/nothing/metadata.json`)}`,
  );
  const app = new App(page);
  await app.open("cloud.laz", app.fixture("format7.laz"));
  await app.settled();
  await expect(app.clouds).toHaveCount(1);
  await page.waitForTimeout(6000);
  await app.settled();
  await expect(page.locator("#message")).toBeEmpty();
});

test("a first node without points: the cloud is in the middle all the same", async ({
  page,
  endless,
}) => {
  const app = await openOnSmallPhone(
    page,
    `${endless.url}/hollow/metadata.json`,
  );
  await app.settled();
  expect((await app.picture()).covered).toBeGreaterThan(0.1);
});

test("a cloud whose other files are missing says so", async ({
  page,
  endless,
}) => {
  await page.goto(
    `/?octree=${encodeURIComponent(`${endless.url}/unfinished/metadata.json`)}`,
  );
  await expect(page.locator("#message")).toContainText(
    "answers 404 for hierarchy.bin",
  );
  await page.route("**/plain/octree.bin", (route) =>
    route.fulfill({
      status: 404,
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.goto(
    `/?octree=${encodeURIComponent(`${endless.url}/plain/metadata.json`)}`,
  );
  await expect(page.locator("#message")).toContainText(
    "answers 404 for octree.bin",
  );
});

test("the page may only reach the site that its link names, and secure ones for a file", async ({
  page,
  endless,
}) => {
  /** Whether the policy lets a request through: what the site answers does not matter. */
  const mayReach = (address: string) =>
    page.evaluate(async (url) => {
      let refused = false;
      document.addEventListener("securitypolicyviolation", () => {
        refused = true;
      });
      await fetch(url).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 50));
      return !refused;
    }, address);
  const link = async (address: string, kind = "octree") => {
    await page.goto(`/?${kind}=${encodeURIComponent(address)}`);
    // The element with this id is on the window too, until the page's own script has run.
    await page.waitForFunction(
      () => "goTo" in (window as unknown as { viewer: object }).viewer,
      undefined,
      { timeout: 5000 },
    );
  };
  await link(`${endless.url}/plain/metadata.json`);
  expect(await mayReach(`${endless.url}/plain/metadata.json`)).toBe(true);
  expect(await mayReach("http://localhost:1/")).toBe(false);
  expect(await mayReach("https://localhost:1/")).toBe(false);
  // A link to a file may lead on to any other site.
  await link(`${endless.url}/closed/metadata.las`, "file");
  expect(await mayReach(`${endless.url}/plain/metadata.json`)).toBe(true);
  expect(await mayReach("https://localhost:1/")).toBe(true);
  expect(await mayReach("http://localhost:1/")).toBe(false);
  for (const address of [
    "",
    "/cloud/",
    "https://x;script-src/cloud/",
    "https://x *.example/",
  ]) {
    await link(address);
    expect(await mayReach(`${endless.url}/plain/metadata.json`)).toBe(false);
  }
});
