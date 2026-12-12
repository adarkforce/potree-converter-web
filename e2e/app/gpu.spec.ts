// What the GPU leaves out, and how it keeps the nearest point of each pixel, must not change the picture.
// Each test draws the same view twice, once as the page does and once with something taken away by a script
// that runs before the page's own, and wants the same picture, bit by bit.
import { makeLas } from "../harness/las.js";
import { expect, test, type App } from "./app.js";

/** Read by the script below, before each page that is opened. */
type Off = "nothing" | "culling" | "together";
const TOGETHER = "atomic-vec2u-min-max";

/** Runs in the page, before its own scripts. It throws, and so no picture comes, when it does not find what to take away. */
function takeAway(together: string): void {
  const off = sessionStorage.getItem("e2e-off");
  const seen = window as unknown as {
    e2eTaken?: string[];
    e2eHad?: boolean;
    e2eArguments?: [GPUDevice, GPUBuffer][];
  };
  seen.e2eTaken = [];
  seen.e2eArguments = [];
  if (!("GPUDevice" in window)) return;
  // The culling's arguments say how many pages it was given and how many it kept: they can be read back.
  const make = GPUDevice.prototype.createBuffer;
  GPUDevice.prototype.createBuffer = function (descriptor) {
    if (
      descriptor.label !== "culling" ||
      descriptor.size !== 16 ||
      !(descriptor.usage & GPUBufferUsage.INDIRECT)
    )
      return make.call(this, descriptor);
    const buffer = make.call(this, {
      ...descriptor,
      usage: descriptor.usage | GPUBufferUsage.COPY_SRC,
    });
    seen.e2eArguments!.push([this, buffer]);
    return buffer;
  };
  if (off === "culling") {
    const create = GPUDevice.prototype.createShaderModule;
    GPUDevice.prototype.createShaderModule = function (descriptor) {
      if (!descriptor.code.includes("fn cull("))
        return create.call(this, descriptor);
      // The test of each of the five sides of the picture against the page's box: without it, every page is kept.
      const side = /if \(dot\(sides\[i\], middle\)[^\n]*\{ return; \}/;
      if (!side.test(descriptor.code))
        throw new Error(
          "e2e: the culling shader has changed, and gpu.spec.ts has to follow it",
        );
      seen.e2eTaken!.push("culling");
      return create.call(this, {
        ...descriptor,
        code: descriptor.code.replace(side, ""),
      });
    };
  }
  if (off === "together") {
    const features = Object.getOwnPropertyDescriptor(
      GPUAdapter.prototype,
      "features",
    )!.get!;
    Object.defineProperty(GPUAdapter.prototype, "features", {
      get(this: GPUAdapter) {
        const all = features.call(this) as GPUSupportedFeatures;
        seen.e2eHad = all.has(together);
        if (seen.e2eHad) seen.e2eTaken!.push("together");
        return new Set([...all].filter((feature) => feature !== together));
      },
    });
  }
}

/** Of the last frame, in all banks: the pages that were given to the culling, and those that it kept. */
function pagesCulled(
  page: App["page"],
): Promise<{ listed: number; kept: number }> {
  return page.evaluate(async () => {
    const { e2eArguments } = window as unknown as {
      e2eArguments: [GPUDevice, GPUBuffer][];
    };
    let [listed, kept] = [0, 0];
    for (const [device, buffer] of e2eArguments) {
      const read = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(buffer, 0, read, 0, 16);
      device.queue.submit([encoder.finish()]);
      const mapped = await read.mapAsync(GPUMapMode.READ).then(
        () => true,
        () => false,
      );
      // A bank that was given back cannot be read.
      if (!mapped) continue;
      const [, pages, , given] = new Uint32Array(read.getMappedRange());
      [listed, kept] = [listed + given!, kept + pages!];
      read.destroy();
    }
    return { listed, kept };
  });
}

/** Opens the stored cloud again, goes close to its corner, where the picture's sides cut through pages, and draws it. */
async function drawn(
  app: App,
  off: Off,
): Promise<{
  bytes: Buffer;
  onGpu: boolean;
  taken: string[];
  had: boolean | undefined;
  pages: { listed: number; kept: number };
}> {
  await app.page.evaluate(
    (value) => sessionStorage.setItem("e2e-off", value),
    off,
  );
  await app.page.goto("/");
  await app.clouds.locator("button").first().click();
  await app.settled();
  const box = (await app.canvas.boundingBox())!;
  const { mouse } = app.page;
  await mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.35);
  for (let i = 0; i < 6; i++) await mouse.wheel(0, -400);
  await app.settled();
  const { bytes, covered } = await app.picture();
  expect(covered).toBeGreaterThan(0.5);
  const state = await app.page.evaluate(() => {
    const seen = window as unknown as {
      e2eTaken: string[];
      e2eHad?: boolean;
      viewer: { gpu: unknown };
    };
    return {
      onGpu: seen.viewer.gpu !== null,
      taken: seen.e2eTaken,
      had: seen.e2eHad,
    };
  });
  return { bytes, ...state, pages: await pagesCulled(app.page) };
}

test.beforeEach(async ({ app, webgl }) => {
  test.skip(
    webgl,
    "only the GPU leaves pages out, and has two ways to keep the nearest point",
  );
  await app.page.addInitScript(takeAway, TOGETHER);
  await app.open(
    "field.las",
    makeLas({ points: 400_000, size: [200, 150, 20] }),
  );
  await app.settled(); // converted and stored
  const onGpu = await app.page.evaluate(
    () =>
      (window as unknown as { viewer: { gpu: unknown } }).viewer.gpu !== null,
  );
  test.skip(!onGpu, "there is no GPU here");
});

test("pages that the GPU leaves out have no point in the picture", async ({
  app,
  browserName,
}) => {
  const kept = await drawn(app, "nothing");
  // Else there would be nothing to compare.
  expect(kept.pages.kept).toBeGreaterThan(0);
  expect(kept.pages.listed - kept.pages.kept).toBeGreaterThan(20); // 60 of 394 on 6 December 2026
  const all = await drawn(app, "culling");
  expect(all.taken).toEqual(["culling"]);
  expect(all.pages.kept).toBe(all.pages.listed);
  // In Playwright's WebKit the same view, drawn twice with nothing left out, differed in 2 visits of 4 (6 December 2026):
  // there the pictures cannot tell what culling changes. Chrome draws it the same every time.
  if (browserName !== "webkit") expect(all.bytes.equals(kept.bytes)).toBe(true);
});

test("a GPU that keeps the nearest point in two passes draws what one pass draws", async ({
  app,
}) => {
  const one = await drawn(app, "nothing");
  const two = await drawn(app, "together");
  test.skip(
    two.had === false,
    `this GPU has no ${TOGETHER}: it draws in two passes already, and has nothing to compare them with`,
  );
  expect(two.taken).toEqual(["together"]);
  expect(two.onGpu).toBe(true);
  expect(two.bytes.equals(one.bytes)).toBe(true);
});
