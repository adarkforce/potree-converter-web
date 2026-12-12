import { expect, type Page } from "@playwright/test";
import { flyTo, stopsOf, type Stop } from "../endless/flight.js";
import {
  resourcesOf,
  type Resources,
  type Window,
} from "../endless/resources.js";
import { heightAt, positionsOf, SIDE } from "../endless/terrain.mjs";
import { openOnSmallPhone, SMALL_PHONE, test } from "./phone.js";

test.use(SMALL_PHONE);

const MB = 1e6;
type Sample = {
  readonly name: string;
  readonly i: number;
  readonly at: readonly number[];
};

/** Three points of each node on screen, in the octree's coordinates. */
function samplesOnScreen(page: Page): Promise<Sample[]> {
  return page.evaluate(() => {
    type Drawn = {
      readonly name: string;
      readonly sceneNode: {
        readonly matrixWorld: { readonly elements: readonly number[] };
        readonly geometry: {
          readonly userData: { readonly every: number };
          getAttribute(name: string): {
            readonly count: number;
            getX(i: number): number;
            getY(i: number): number;
            getZ(i: number): number;
          };
        };
      };
    };
    const { cloud, drawn } = (window as unknown as Window).viewer.shown!.open;
    return (drawn as unknown as readonly Drawn[]).flatMap(
      ({ name, sceneNode }) => {
        const { elements } = sceneNode.matrixWorld;
        const points = sceneNode.geometry.getAttribute("position");
        return [0, points.count >> 1, points.count - 1].map((i) => ({
          name,
          // With WebGPU the page only has one of so many.
          i: i * sceneNode.geometry.userData.every,
          at: [
            points.getX(i) + elements[12]! - cloud.position.x,
            points.getY(i) + elements[13]! - cloud.position.y,
            points.getZ(i) + elements[14]! - cloud.position.z,
          ],
        }));
      },
    );
  });
}

test("four thousand trillion points, and a small phone that never runs out of anything", async ({
  page,
  endless,
  browserName,
}) => {
  endless.conditions.delay = 10;
  await openOnSmallPhone(page, `${endless.url}/plain/metadata.json`);
  const stops = stopsOf(19);
  const held: Resources[] = [];
  for (const [i, stop] of stops.entries()) {
    if (i === 0) continue;
    await flyTo(page, stops[i - 1]!, stop, 1.2);
    await page.waitForTimeout(500);
    if (i % 3 === 0) held.push(await resourcesOf(page));
  }
  const most = (key: keyof Resources) =>
    Math.max(...held.map((resources) => resources[key]));

  // Only Chromium can measure it; the viewer's own limits are the same everywhere.
  if (browserName === "chromium") expect(most("memory")).toBeLessThan(110 * MB);
  expect(most("gpuBuffers")).toBeLessThan(80 * MB);
  expect(most("gpuTextures")).toBeLessThan(80 * MB);
  expect(most("workers")).toBeLessThanOrEqual(6);
  // With 16 bytes a point instead of 33, twice the nodes are loaded in the same memory, and their children are known.
  expect(most("knownNodes")).toBeLessThan(8_000);
  expect(most("drawnNodes")).toBeLessThanOrEqual(2000);
  expect(endless.counts.mostAtOnce).toBeLessThanOrEqual(8);
  // It went on finding new places all the way, and holds no more for it. Firefox and WebKit on GitHub's machines draw so few
  // frames with llvmpipe that what the flight asks for varies: 917, 843 and 819 nodes for about 740 held (6 December 2026).
  if (!(process.env.CI && browserName !== "chromium"))
    expect(endless.counts.nodes).toBeGreaterThan(most("loadedNodes") * 1.3);
  // Without a GPU it draws few frames, and gets to the end before its memory is full.
  if (!process.env.CI)
    expect(held.at(-1)!.loadedNodes).toBeLessThan(
      held.at(-3)!.loadedNodes * 1.25,
    );
});

for (const encoding of ["plain", "brotli"]) {
  test(`the ${encoding} points lie where they are, from the whole land to a few steps from the ground`, async ({
    page,
    endless,
  }) => {
    const app = await openOnSmallPhone(
      page,
      `${endless.url}/${encoding}/metadata.json`,
    );
    const [x, y] = [SIDE * 0.71, SIDE * 0.83];
    let from: Stop = { x, y, z: heightAt(x, y), distance: SIDE };
    let samples: Sample[] = [];
    for (const distance of [SIDE, 20_000, 300, 6]) {
      const to = { ...from, distance };
      await flyTo(page, from, to, 0.5);
      await app.settled();
      samples = await samplesOnScreen(page);
      expect(samples.length).toBeGreaterThan(9);
      const misplaced = samples.filter(({ name, i, at }) => {
        // 32-bit numbers from the node's corner.
        const precision = 0.002 + SIDE / 2 ** (name.length - 1) / 2 ** 22;
        const there = positionsOf(name).slice(i * 3, i * 3 + 3);
        return at.some(
          (value, axis) => Math.abs(value - there[axis]!) > precision,
        );
      });
      expect(misplaced).toEqual([]);
      expect((await app.picture()).covered).toBeGreaterThan(0.5);
      from = to;
    }
    // The last places in octree.bin are beyond the whole numbers that JavaScript's own numbers hold.
    expect(
      Math.max(...samples.map(({ name }) => name.length - 1)),
    ).toBeGreaterThanOrEqual(17);
  });
}

test("a server that stops answering is asked less and less, and the cloud goes on when it is back", async ({
  page,
  endless,
}) => {
  const app = await openOnSmallPhone(
    page,
    `${endless.url}/plain/metadata.json`,
  );
  await app.settled();
  const [start, there] = stopsOf(2) as [Stop, Stop];
  endless.conditions.failing = true;
  const before = endless.counts.requests;
  await flyTo(page, start, there, 1);
  await page.waitForTimeout(5000);
  const asked = endless.counts.requests - before;
  expect(asked).toBeGreaterThan(0);
  expect(asked).toBeLessThan(60);
  await expect(page.locator("#points-shown")).toHaveText(
    "Waiting for the server",
  );
  endless.conditions.failing = false;
  await expect(page.locator("#points-shown")).toHaveText(/shown$/, {
    timeout: 20_000,
  });
  await app.settled();
});

test("while the points are on their way, a view that does not change is not drawn again", async ({
  page,
  endless,
  webgl,
}) => {
  test.skip(webgl, "potree-core draws every frame");
  await page.addInitScript(() => {
    if (!("GPUQueue" in window)) return;
    const { submit } = GPUQueue.prototype;
    Object.assign(window, { submits: 0 });
    GPUQueue.prototype.submit = function (this: GPUQueue, buffers) {
      (window as unknown as { submits: number }).submits++;
      return submit.call(this, buffers);
    };
  });
  const app = await openOnSmallPhone(
    page,
    `${endless.url}/plain/metadata.json`,
  );
  await app.settled();
  test.skip(
    await page.evaluate(
      () =>
        (window as unknown as { viewer: { gpu: unknown } }).viewer.gpu === null,
    ),
    "there is no GPU here",
  );
  const [start, there] = stopsOf(2) as [Stop, Stop];
  endless.conditions.delay = 8000;
  await flyTo(page, start, there, 1);
  await page.waitForTimeout(2000); // the last movements and colours
  const submitted = () =>
    page.evaluate(() => (window as unknown as { submits: number }).submits);
  const before = await submitted();
  await page.waitForTimeout(1000);
  await expect(page.locator("#points-shown")).toHaveAttribute("data-loading");
  expect(await submitted()).toBe(before);
  endless.conditions.delay = 0;
  await app.settled();
  expect(await submitted()).toBeGreaterThan(before);
});

test("a place seen a moment ago comes back from memory, and the memory stays under its limit", async ({
  page,
  endless,
}) => {
  const app = await openOnSmallPhone(
    page,
    `${endless.url}/plain/metadata.json`,
  );
  const [, here, there] = stopsOf(3) as [Stop, Stop, Stop];
  const near: Stop = { ...here, x: here.x + here.distance * 0.3 };
  const memory = () =>
    page.evaluate(() => {
      const { memory } = (
        window as unknown as {
          viewer: {
            shown: { open: { memory: { bytes: number; limit: number } } };
          };
        }
      ).viewer.shown.open;
      return { bytes: memory.bytes, limit: memory.limit };
    });
  const first = await memory();
  await flyTo(page, there, here, 1);
  await app.settled();
  const drawnHere = await page.evaluate(() =>
    (
      window as unknown as {
        viewer: { shown: { open: { drawn: { name: string }[] } } };
      }
    ).viewer.shown.open.drawn.map(({ name }) => name),
  );
  expect(drawnHere.length).toBeGreaterThan(10);
  await flyTo(page, here, near, 0.5);
  await app.settled();
  // Which nodes are asked for on the way back. How many is not the point: the number of points follows how fast frames are drawn, and may have grown.
  await page.evaluate(() => {
    type Loader = { load(node: { name: string }): Promise<void> };
    const w = window as unknown as {
      asked: string[];
      viewer: { shown: { open: { loader: Loader } } };
    };
    const { loader } = w.viewer.shown.open;
    const load = loader.load.bind(loader);
    w.asked = [];
    loader.load = (node) => {
      w.asked.push(node.name);
      return load(node);
    };
  });
  await flyTo(page, near, here, 0.5);
  await app.settled();
  const asked = new Set(
    await page.evaluate(() => (window as unknown as { asked: string[] }).asked),
  );
  // What was drawn here a moment ago is still in memory: nothing, or almost nothing, of it is asked for again.
  expect(
    drawnHere.filter((name) => asked.has(name)).length,
  ).toBeLessThanOrEqual(3);
  // Far away and back, many times: the limit does not shrink, and what is held stays under it.
  const far = stopsOf(9);
  for (const [i, stop] of far.entries()) {
    await flyTo(page, i === 0 ? here : far[i - 1]!, stop, 0.6);
    await page.waitForTimeout(300);
  }
  await app.settled();
  const last = await memory();
  expect(last.limit).toBe(first.limit);
  expect(last.bytes).toBeLessThanOrEqual(last.limit * 1.05);
});

test("a cloud that cannot be read says why", async ({ page, endless }) => {
  const message = page.locator("#message");
  const opens = async (address: string) => {
    await page.goto(`/?octree=${encodeURIComponent(address)}`);
  };
  await opens(`${endless.url}/whole/metadata.json`);
  await expect(message).toContainText("only sends whole files");
  // What was on its way when the answer was cut, and not the 4 GB of the file.
  expect(endless.counts.bytes).toBeLessThan(100 * MB);
  await opens(`${endless.url}/closed/metadata.json`);
  await expect(message).toContainText("does not allow other sites");
  await opens(`${endless.url}/plain/nothing/metadata.json`);
  await expect(message).toContainText("answers 404");
  await opens("/favicon.svg");
  await expect(message).not.toBeEmpty();
});

test("a closed cloud leaves nothing behind", async ({
  page,
  endless,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "Only Chromium lets a page collect its garbage now, with measureUserAgentSpecificMemory.",
  );
  const app = await openOnSmallPhone(
    page,
    `${endless.url}/plain/metadata.json`,
  );
  await app.settled();
  /** Of the cloud and the points on screen, how many are still in memory after all that nobody holds has been freed. */
  const kept = () =>
    page.evaluate(async () => {
      type Held = Window & { held?: readonly WeakRef<object>[] };
      const { viewer } = window as unknown as Held;
      const { cloud, drawn } = viewer.shown?.open ?? {};
      if (cloud) {
        const nodes = drawn as unknown as readonly {
          readonly sceneNode: { readonly geometry: object };
        }[];
        (window as unknown as Held).held = [
          cloud,
          ...nodes.map(({ sceneNode }) => sceneNode.geometry),
        ].map((object) => new WeakRef(object));
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      await (
        performance as unknown as {
          measureUserAgentSpecificMemory(): Promise<unknown>;
        }
      ).measureUserAgentSpecificMemory();
      return (window as unknown as Held).held!.filter((reference) =>
        reference.deref(),
      ).length;
    });
  expect(await kept()).toBeGreaterThan(10);
  // On a phone the panel opens on request.
  await page.locator("#panel").click();
  await page.locator("#show-samples").click();
  await page.waitForTimeout(1000);
  expect(await kept()).toBe(0);
  const { buffers, textures, workers } = await page.evaluate(
    () => (window as unknown as Window).counted,
  );
  expect(buffers).toBeLessThan(MB);
  expect(textures).toBeLessThan(MB);
  expect(workers).toBe(0);
});

test("fingers: one turns, two pan and pinch", async ({
  page,
  endless,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "Two fingers at once can only be sent through Chrome's DevTools protocol. Safari on an iPhone: e2e/safari.",
  );
  const app = await openOnSmallPhone(
    page,
    `${endless.url}/plain/metadata.json`,
  );
  await app.settled();
  type Pose = {
    readonly position: readonly number[];
    readonly forward: readonly number[];
  };
  const pose = () =>
    page.evaluate((): Pose => {
      const { camera } = (
        window as unknown as {
          viewer: {
            camera: {
              position: { toArray(): number[] };
              matrixWorld: { elements: number[] };
            };
          };
        }
      ).viewer;
      return {
        position: camera.position.toArray(),
        forward: camera.matrixWorld.elements
          .slice(8, 11)
          .map((value) => -value),
      };
    });
  const apart = (a: readonly number[], b: readonly number[]) =>
    Math.hypot(...a.map((value, i) => value - b[i]!));
  const cdp = await page.context().newCDPSession(page);
  const box = (await app.canvas.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  /** Each finger as its first and its last place, from the middle of the picture. */
  const drag = async (
    fingers: readonly (readonly [number, number, number, number])[],
  ) => {
    const at = (part: number) =>
      fingers.map(([fromX, fromY, toX, toY], id) => ({
        id,
        x: x + fromX + (toX - fromX) * part,
        y: y + fromY + (toY - fromY) * part,
      }));
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: at(0),
    });
    for (let step = 1; step <= 10; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: at(step / 10),
      });
      await page.waitForTimeout(16);
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await app.settled();
    return pose();
  };
  const start = await pose();
  const turned = await drag([[0, 0, 80, 0]]);
  expect(apart(turned.forward, start.forward)).toBeGreaterThan(0.2);

  const panned = await drag([
    [-30, 0, -30, 60],
    [30, 0, 30, 60],
  ]);
  expect(apart(panned.forward, turned.forward)).toBeLessThan(0.01);
  const distance = Math.hypot(...turned.position);
  expect(apart(panned.position, turned.position)).toBeGreaterThan(
    distance * 0.03,
  );

  const pinched = await drag([
    [-30, 0, -100, 0],
    [30, 0, 100, 0],
  ]);
  expect(apart(pinched.forward, panned.forward)).toBeLessThan(0.01);
  const closer = panned.forward.reduce(
    (sum, value, i) =>
      sum + value * (pinched.position[i]! - panned.position[i]!),
    0,
  );
  expect(closer).toBeGreaterThan(distance * 0.2);
});
