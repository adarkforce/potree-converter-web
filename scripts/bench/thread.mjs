// The page's thread while a person moves over a country: node scripts/bench/thread.mjs <label> <cpuRate>
// Needs a built demo served with its headers on BASE (default http://localhost:4300) and Chrome.
// Long animation frames (script time by source), frame intervals, and crossOriginIsolated.
// QUERY is added to the page's address (e.g. "&renderer=webgl"); EDL=off turns eye-dome lighting off.
import { createRequire } from "node:module";
import { appendFileSync } from "node:fs";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("@playwright/test");
const [label = "x", rate = "1"] = process.argv.slice(2);
const OUT = process.env.OUT ?? "thread.jsonl";
const WIDTH = 1600;
const HEIGHT = 950;
const LEGS = [
  ["ArrowRight", 2500],
  ["w", 2000],
  ["d", 2000],
  ["ArrowLeft", 2500],
  ["s", 2000],
];

const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu"],
});
const page = await browser.newPage({
  viewport: { width: WIDTH, height: HEIGHT },
  deviceScaleFactor: 2,
});
const cdp = await page.context().newCDPSession(page);
await page.addInitScript(() => {
  window.loaf = [];
  window.frameIntervals = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (!window.recording) continue;
      const scripts = e.scripts.map((s) => ({
        src: (s.sourceURL || s.invoker || "?")
          .split("/")
          .pop()
          .split("?")[0]
          .slice(0, 40),
        fn: (s.sourceFunctionName || s.invoker || "").slice(0, 40),
        ms: s.duration,
        forced: s.forcedStyleAndLayoutDuration,
      }));
      window.loaf.push({
        ms: e.duration,
        block: e.blockingDuration,
        render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0,
        scripts,
      });
    }
  }).observe({ type: "long-animation-frame", buffered: false });
  let last = 0;
  const tick = (t) => {
    if (window.recording && last) window.frameIntervals.push(t - last);
    last = t;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
await page.goto(
  `${process.env.BASE ?? "http://localhost:4300"}/?country=netherlands${process.env.QUERY ?? ""}`,
);
await page.waitForFunction(() => window.viewer?.shown?.open, null, {
  timeout: 60_000,
});
if (process.env.EDL === "off")
  await page.locator("#eye-dome-lighting").uncheck();
const environment = await page.evaluate(() => ({
  iso: crossOriginIsolated,
  sab: typeof SharedArrayBuffer,
  gpu: !!window.viewer.gpu,
  cores: navigator.hardwareConcurrency,
  conn: navigator.connection
    ? {
        et: navigator.connection.effectiveType,
        down: navigator.connection.downlink,
        rtt: navigator.connection.rtt,
      }
    : null,
}));
/** Until the view has been still and fully loaded for 1.5 s, or 90 s have passed. */
async function waitForRest() {
  let stillChecks = 0;
  const started = Date.now();
  while (Date.now() - started < 90_000 && stillChecks < 6) {
    await page.waitForTimeout(250);
    stillChecks = (await page.evaluate(() => {
      const viewer = window.viewer;
      const open = viewer.shown.open;
      return !open.loading && !viewer.moving && open.drawn.length > 0;
    }))
      ? stillChecks + 1
      : 0;
  }
}
await waitForRest();
await page.evaluate(() => window.viewer.flyTo([121_846, 487_900, 5], 600));
await waitForRest();
await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(rate) });
await page.evaluate(() => {
  window.recording = true;
});
for (const [key, ms] of LEGS) {
  await page.mouse.move(WIDTH / 2, HEIGHT / 2);
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
  await page.waitForTimeout(400);
}
await page.waitForTimeout(3000);
const measured = await page.evaluate(() => {
  window.recording = false;
  const intervals = window.frameIntervals.toSorted((a, b) => a - b);
  const quantile = (q) =>
    +(intervals[Math.floor(q * (intervals.length - 1))] ?? 0).toFixed(1);
  const msBySource = {};
  for (const frame of window.loaf)
    for (const script of frame.scripts) {
      const source = script.src + " " + script.fn;
      msBySource[source] = (msBySource[source] ?? 0) + script.ms;
    }
  const top = Object.entries(msBySource)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([source, ms]) => [source, Math.round(ms)]);
  const longFrames = window.loaf.map((l) => l.ms).sort((a, b) => b - a);
  return {
    frames: intervals.length,
    p50: quantile(0.5),
    p95: quantile(0.95),
    p99: quantile(0.99),
    worst: quantile(1),
    over50: longFrames.length,
    loafTotal: Math.round(longFrames.reduce((sum, ms) => sum + ms, 0)),
    blocking: Math.round(window.loaf.reduce((sum, l) => sum + l.block, 0)),
    longest: Math.round(longFrames[0] ?? 0),
    top,
    points: window.viewer.shown.open.drawn.reduce(
      (sum, node) => sum + node.numPoints,
      0,
    ),
  };
});
const row = {
  label,
  rate: Number(rate),
  query: process.env.QUERY ?? "",
  edl: process.env.EDL !== "off",
  ...environment,
  ...measured,
  when: new Date().toISOString(),
};
console.log(JSON.stringify(row));
appendFileSync(OUT, JSON.stringify(row) + "\n");
await browser.close();
