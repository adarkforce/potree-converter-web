// One viewer, one dataset, one run, measured the same way for every viewer:
//   node scripts/compare-viewers/measure.mjs <viewer> <dataset> <run>     (viewers and datasets: viewers.mjs)
// Rows go to OUT (default compare.jsonl). Headless Chrome on Metal, 1600x950 at 2x, as scripts/bench/thread.mjs.
//
// What is measured, from the page's navigation start:
// - firstPicture: the first frame in which points were drawn (WebGL draw calls in POINTS mode, or the viewer's own count).
// - fullDetail: the last change of the points drawn, once they have not changed for QUIET seconds (at the viewer's home view).
// - points: points drawn in the last frame at rest. WebGL: the largest count drawn into one framebuffer in a frame,
//   so that picking and shadow passes are not added to the picture's.
// - while moving (the same mouse drags and wheel turns for all): frame intervals p50/p95/p99, long animation frames.
// - peakMB: the largest resident memory of all of this Chrome's processes together (ps rss, sampled every 250 ms).
import { createRequire } from "node:module";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir, loadavg } from "node:os";
import { join } from "node:path";
import { VIEWERS, DATASETS } from "./viewers.mjs";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("@playwright/test");

const [name, dataset, run = "1"] = process.argv.slice(2);
const viewer = VIEWERS[name];
const data = DATASETS[dataset];
if (!viewer || !data)
  throw new Error(
    `usage: measure.mjs <${Object.keys(VIEWERS)}> <${Object.keys(DATASETS)}> <run>`,
  );
const OUT = process.env.OUT ?? "compare.jsonl";
const WIDTH = 1600;
const HEIGHT = 950;
/** Seconds without a change in the points drawn nor a request, to call the view at rest. */
const QUIET = 5;
/** Seconds to wait for the first rest. */
const LIMIT = 240;

const profile = mkdtempSync(join(tmpdir(), "compare-viewers-"));
function rssMB() {
  try {
    const pids = execFileSync("pgrep", ["-f", "--", profile])
      .toString()
      .trim()
      .split("\n");
    return (
      execFileSync("ps", ["-o", "rss=", "-p", pids.join(",")])
        .toString()
        .trim()
        .split("\n")
        .reduce((sum, kilobytes) => sum + Number(kilobytes), 0) / 1024
    );
  } catch {
    return 0;
  }
}
const context = await chromium.launchPersistentContext(profile, {
  channel: "chrome",
  headless: true,
  viewport: { width: WIDTH, height: HEIGHT },
  deviceScaleFactor: 2,
  args: [
    "--enable-gpu",
    "--use-angle=metal",
    "--enable-unsafe-webgpu",
    "--disable-features=LocalNetworkAccessChecks",
  ],
});
let peakMB = 0;
const sampler = setInterval(() => {
  peakMB = Math.max(peakMB, rssMB());
}, 250);
const page = context.pages()[0] ?? (await context.newPage());
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
let lastRequest = Date.now();
let bytes = 0;
context.on("request", () => {
  lastRequest = Date.now();
});
context.on("requestfinished", async (r) => {
  lastRequest = Date.now();
  const sizes = await r.sizes().catch(() => null);
  bytes += sizes?.responseBodySize ?? 0;
});

await page.addInitScript(() => {
  const cv = (window.__cv = {
    last: 0,
    first: null,
    frames: [],
    loaf: [],
    rec: false,
    moving: [],
  });
  const POINTS = 0;
  const READ_FRAMEBUFFER = 0x8ca8;
  const pointsPerFramebuffer = new Map();
  let framebuffer = null;
  const countDrawn = (points) =>
    pointsPerFramebuffer.set(
      framebuffer,
      (pointsPerFramebuffer.get(framebuffer) ?? 0) + points,
    );
  for (const Context of [
    window.WebGLRenderingContext,
    window.WebGL2RenderingContext,
  ]) {
    if (!Context) continue;
    const gl = Context.prototype;
    const { drawArrays, drawElements, bindFramebuffer } = gl;
    gl.bindFramebuffer = function (target, fb) {
      if (target !== READ_FRAMEBUFFER) framebuffer = fb;
      return bindFramebuffer.call(this, target, fb);
    };
    gl.drawArrays = function (mode, first, count) {
      if (mode === POINTS) countDrawn(count);
      return drawArrays.call(this, mode, first, count);
    };
    gl.drawElements = function (mode, count, type, offset) {
      if (mode === POINTS) countDrawn(count);
      return drawElements.call(this, mode, count, type, offset);
    };
    if (gl.drawArraysInstanced) {
      const { drawArraysInstanced } = gl;
      gl.drawArraysInstanced = function (mode, first, count, instances) {
        if (mode === POINTS) countDrawn(count * instances);
        return drawArraysInstanced.call(this, mode, first, count, instances);
      };
    }
  }
  new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      if (cv.rec) cv.loaf.push({ ms: e.duration, block: e.blockingDuration });
  }).observe({ type: "long-animation-frame", buffered: false });
  let prev = 0;
  const tick = (t) => {
    const drawn = Math.max(0, ...pointsPerFramebuffer.values());
    pointsPerFramebuffer.clear();
    const counted =
      typeof window.__cvPoints === "function" ? window.__cvPoints() : 0;
    const points = Math.max(drawn, counted);
    if (points > 0) {
      cv.last = points;
      cv.first ??= t;
    }
    if (cv.rec && prev) cv.frames.push(t - prev);
    if (cv.rec) cv.moving.push(points);
    prev = t;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
if (viewer.points) await page.addInitScript(viewer.points);

await page.waitForTimeout(1500);
/** The same Chrome with an empty page: what any viewer costs on top of it is peakMB - baseMB. */
const baseMB = rssMB();
const load = loadavg()[0];
const started = Date.now();
await page.goto(viewer.url(data), { timeout: 120_000 });
if (viewer.after) await viewer.after(page, data);
// At rest: points unchanged and no request for QUIET seconds.
let value = -1;
let changedAt = 0;
let stable = 0;
while ((Date.now() - started) / 1000 < LIMIT) {
  await page.waitForTimeout(250);
  const sample = await page.evaluate(() => ({
    last: window.__cv.last,
    at: performance.now(),
  }));
  if (sample.last !== value) {
    value = sample.last;
    changedAt = sample.at;
    stable = 0;
  } else stable += 0.25;
  if (value > 0 && stable >= QUIET && Date.now() - lastRequest > QUIET * 1000)
    break;
}
const rest = await page.evaluate(() => ({
  first: window.__cv.first,
  points: window.__cv.last,
}));
const restMB = rssMB();
if (process.env.SHOTS)
  await page.screenshot({
    path: join(process.env.SHOTS, `${name}-${dataset}-${run}.png`),
    scale: "css",
  });

// Moving: three drags and two wheel turns, at 60 steps a second, the same for every viewer.
await page.evaluate(() => {
  Object.assign(window.__cv, { rec: true, frames: [], loaf: [], moving: [] });
});
const drag = async (dx, dy, steps) => {
  for (let i = 0; i < steps; i++) {
    await page.mouse.move(WIDTH / 2 + dx * i, HEIGHT / 2 + dy * i);
    await page.waitForTimeout(16);
  }
};
await page.mouse.move(WIDTH / 2, HEIGHT / 2);
await page.mouse.down();
await drag(5, 0, 120);
await page.mouse.up();
await page.mouse.move(WIDTH / 2, HEIGHT / 2);
for (let i = 0; i < 40; i++) {
  await page.mouse.wheel(0, -60);
  await page.waitForTimeout(40);
}
await page.mouse.down();
await drag(-5, 1, 120);
await page.mouse.up();
await page.mouse.move(WIDTH / 2, HEIGHT / 2);
for (let i = 0; i < 40; i++) {
  await page.mouse.wheel(0, 60);
  await page.waitForTimeout(40);
}
await page.mouse.down();
await drag(0, 3, 90);
await page.mouse.up();
await page.waitForTimeout(1000);
const movingRaw = await page.evaluate(() => {
  const cv = window.__cv;
  cv.rec = false;
  const intervals = cv.frames.toSorted((a, b) => a - b);
  const quantile = (q) =>
    +(intervals[Math.floor(q * (intervals.length - 1))] ?? 0).toFixed(1);
  const points = cv.moving.toSorted((a, b) => a - b);
  return {
    frames: intervals.length,
    p50: quantile(0.5),
    p95: quantile(0.95),
    p99: quantile(0.99),
    worst: quantile(1),
    loaf: cv.loaf.length,
    blockingMs: Math.round(cv.loaf.reduce((sum, l) => sum + l.block, 0)),
    movingPoints: points[Math.floor(points.length / 2)] ?? 0,
  };
});
// At rest again after moving: what a person sees once they have looked around (same rule as the first rest).
let after = -1;
stable = 0;
for (const t0 = Date.now(); Date.now() - t0 < 90_000;) {
  await page.waitForTimeout(250);
  const points = await page.evaluate(() => window.__cv.last);
  if (points !== after) {
    after = points;
    stable = 0;
  } else stable += 0.25;
  if (stable >= QUIET && Date.now() - lastRequest > QUIET * 1000) break;
}
const moving = { ...movingRaw, pointsAfter: after };
clearInterval(sampler);
const extra = viewer.report
  ? await page.evaluate(viewer.report).catch((e) => String(e))
  : null;
const version = context.browser()?.version() ?? null;
await context.close();
rmSync(profile, { recursive: true, force: true });
const row = {
  viewer: name,
  dataset,
  run: Number(run),
  firstPicture: rest.first && +(rest.first / 1000).toFixed(2),
  fullDetail: +(changedAt / 1000).toFixed(2),
  points: rest.points,
  baseMB: Math.round(baseMB),
  restMB: Math.round(restMB),
  peakMB: Math.round(peakMB),
  mb: +(bytes / 1e6).toFixed(1),
  ...moving,
  extra,
  errors: errors.slice(0, 3),
  load: +load.toFixed(2),
  chrome: version,
  when: new Date().toISOString(),
};
console.log(JSON.stringify(row));
appendFileSync(OUT, JSON.stringify(row) + "\n");
