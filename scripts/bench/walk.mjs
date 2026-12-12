// A walk with held keys over a country, as a person moves: node scripts/bench/walk.mjs <label> [runs] [memoryGB]
// Needs a built demo served with its headers (npm run build, then vite preview on BASE) and Chrome.
// After each leg: seconds from the end of the move until 90% and 98% of pixels match the picture at rest, and MB in the leg.
// Environment: RATE (bytes/s, e.g. 3000000 = 3 MB/s), LATENCY (ms), POINTS (millions), BASE (url), LEGS (how many),
// FIXED (most requests in flight), OUT (where the rows go). `requests` in a leg is the mean number on their way.
import { createRequire } from "node:module";
import { appendFileSync } from "node:fs";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("@playwright/test");
const [label = "base", runs = "3", memory = ""] = process.argv.slice(2);
const OUT = process.env.OUT ?? "walk.jsonl";
const WIDTH = 1600;
const HEIGHT = 950;
const LEGS_ALL = [
  ["orbit right", "ArrowRight", 1500],
  ["orbit back", "ArrowLeft", 1500],
  ["forward", "w", 1500],
  ["back", "s", 1500],
  ["sideways", "d", 1500],
  ["sideways back", "a", 1500],
  ["turn round", "ArrowRight", 4000],
  ["turn back", "ArrowLeft", 4000],
];
const LEGS = process.env.LEGS
  ? LEGS_ALL.slice(0, Number(process.env.LEGS))
  : LEGS_ALL;

/** Seconds from `from` until the view came to rest: the 2 s it must stay still are not counted. */
async function waitForRest(page, from) {
  let stillChecks = 0;
  while (Date.now() - from < 300_000 && stillChecks < 8) {
    await page.waitForTimeout(250);
    stillChecks = (await page.evaluate(() => {
      const viewer = window.viewer;
      const open = viewer?.shown?.open;
      return (
        !!open &&
        !open.loading &&
        !viewer.moving &&
        viewer.navigation.destination === null &&
        open.drawn.length > 0
      );
    }))
      ? stillChecks + 1
      : 0;
  }
  return (Date.now() - from) / 1000 - 2;
}

async function move(page, key, ms) {
  await page.mouse.move(WIDTH / 2, HEIGHT / 2);
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
}

async function walk(run) {
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--enable-gpu", "--use-angle=metal", "--enable-unsafe-webgpu"],
  });
  const page = await browser.newPage({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 2,
  });
  if (process.env.RATE) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: Number(process.env.LATENCY ?? 60),
      downloadThroughput: Number(process.env.RATE),
      uploadThroughput: 1e6,
    });
  }
  if (memory)
    await page.addInitScript(
      (gb) =>
        Object.defineProperty(Navigator.prototype, "deviceMemory", {
          get: () => gb,
        }),
      Number(memory),
    );
  let bytes = 0;
  let leg = "start";
  /** The leg that first asked for each part of a file, and how often a later leg asked for it again. */
  const firstLegOfPart = new Map();
  const repeats = {};
  page.on("request", (r) => {
    if (!r.url().includes("amazonaws")) return;
    const part =
      r.url().split("/").pop() +
      " " +
      (r.headers()["range"] ?? "").split("-")[0];
    if (firstLegOfPart.has(part)) {
      const legs = leg + " <- " + firstLegOfPart.get(part);
      repeats[legs] = (repeats[legs] ?? 0) + 1;
    } else firstLegOfPart.set(part, leg);
  });
  page.on("requestfinished", async (r) => {
    if (!r.url().includes("amazonaws")) return;
    const res = await r.response().catch(() => null);
    bytes += Number(res?.headers()["content-length"] ?? 0);
  });
  await page.addInitScript(() => {
    window.shots = [];
    const SHOT_WIDTH = 320;
    const SHOT_HEIGHT = 190;
    let drawn = false;
    let last = -1e9;
    let canvas;
    let context;
    const { getCurrentTexture } = GPUCanvasContext.prototype;
    const { submit } = GPUQueue.prototype;
    GPUCanvasContext.prototype.getCurrentTexture = function () {
      drawn = true;
      return getCurrentTexture.call(this);
    };
    GPUQueue.prototype.submit = function (list) {
      submit.call(this, list);
      const viewer = window.viewer;
      if (!drawn || !viewer?.gpu || !window.recording) return;
      drawn = false;
      const now = performance.now();
      if (now - last < 100) return;
      last = now;
      canvas ??= new OffscreenCanvas(SHOT_WIDTH, SHOT_HEIGHT);
      context ??= canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(viewer.gpu.canvas, 0, 0, SHOT_WIDTH, SHOT_HEIGHT);
      window.shots.push({
        t: now,
        img: context.getImageData(0, 0, SHOT_WIDTH, SHOT_HEIGHT).data.slice(),
      });
    };
  });
  await page.goto(
    `${process.env.BASE ?? "http://localhost:4300"}/?country=netherlands`,
  );
  await page.waitForFunction(() => window.viewer?.shown?.open, null, {
    timeout: 60_000,
  });
  if (process.env.FIXED)
    await page.evaluate((m) => {
      window.viewer.shown.open.loader.parts.most = m;
    }, Number(process.env.FIXED));
  await page.evaluate(() => {
    window.limits = [];
    setInterval(() => {
      if (window.recording)
        window.limits.push(window.viewer.shown.open.loader.onTheirWay.size);
    }, 100);
  });
  if (process.env.POINTS)
    await page.evaluate((m) => {
      const b = document.querySelector("#point-budget");
      b.value = m;
      b.dispatchEvent(new Event("input", { bubbles: true }));
    }, process.env.POINTS);
  const opened = Date.now();
  await waitForRest(page, Date.now());
  const firstPicture = (Date.now() - opened) / 1000;
  await page.evaluate(() => window.viewer.flyTo([121_846, 487_900, 5], 900));
  const flown = Date.now();
  await waitForRest(page, Date.now());
  const flight = (Date.now() - flown) / 1000;
  await page.addStyleTag({
    content:
      "#toolbar,#points-shown,#downloaded,#panel{display:none!important}",
  });
  const legs = [];
  for (const [name, key, ms] of LEGS) {
    const before = bytes;
    leg = name;
    await page.evaluate(() => {
      window.shots = [];
      window.recording = true;
    });
    await move(page, key, ms);
    const ended = await page.evaluate(() => performance.now());
    const settled = await waitForRest(page, Date.now());
    await page.waitForTimeout(300);
    const measured = await page.evaluate((end) => {
      window.recording = false;
      const shots = window.shots;
      const final = shots.at(-1).img;
      /** The share of pixels within 24 levels of the picture at rest in each channel. */
      const shareLikeFinal = (img) => {
        let n = 0;
        for (let i = 0; i < img.length; i += 4)
          if (
            Math.max(
              Math.abs(img[i] - final[i]),
              Math.abs(img[i + 1] - final[i + 1]),
              Math.abs(img[i + 2] - final[i + 2]),
            ) <= 24
          )
            n++;
        return n / (img.length / 4);
      };
      const after = shots
        .filter((s) => s.t >= end)
        .map((s) => ({ t: (s.t - end) / 1000, same: shareLikeFinal(s.img) }));
      const secondsUntil = (share) =>
        after.find((s) => s.same >= share)?.t ?? null;
      const inFlight = window.limits.splice(0);
      return {
        at90: secondsUntil(0.9),
        at98: secondsUntil(0.98),
        atEnd: after[0]?.same ?? null,
        points: window.viewer.shown.open.drawn.reduce(
          (sum, node) => sum + node.numPoints,
          0,
        ),
        requests: inFlight.length
          ? +(
              inFlight.reduce((sum, n) => sum + n, 0) / inFlight.length
            ).toFixed(1)
          : null,
      };
    }, ended);
    legs.push({
      name,
      ...measured,
      settled: +settled.toFixed(2),
      mb: +((bytes - before) / 1e6).toFixed(1),
    });
  }
  await browser.close();
  const env = {
    FIXED: process.env.FIXED,
    RATE: process.env.RATE,
    LATENCY: process.env.LATENCY,
    POINTS: process.env.POINTS,
    BASE: process.env.BASE,
    LEGS: process.env.LEGS,
  };
  const row = {
    label,
    run,
    memory,
    env,
    firstPicture,
    flight,
    legs,
    repeats,
    sum90: +legs.reduce((s, l) => s + (l.at90 ?? 30), 0).toFixed(2),
    sum98: +legs.reduce((s, l) => s + (l.at98 ?? 30), 0).toFixed(2),
    mb: +legs.reduce((s, l) => s + l.mb, 0).toFixed(1),
    when: new Date().toISOString(),
  };
  console.log(JSON.stringify(row));
  appendFileSync(OUT, JSON.stringify(row) + "\n");
}
for (let run = 1; run <= Number(runs); run++) await walk(run);
