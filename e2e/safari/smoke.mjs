// The demo in real Safari, which Playwright cannot drive: its WebKit is a build of its own, without Safari's
// settings, graphics or storage. Opens six pages and checks each one: isolated, WebGPU or WebGL as expected, no
// error in the console, points on the screen. Needs `npm run build`.
//
//   npm run test:safari                    drives Safari through safaridriver (Safari > Settings > Developer >
//                                          Allow remote automation), and saves a picture of each page
//   node e2e/safari/smoke.mjs --serve      only serves, and prints what each page reports: for Safari on an iPhone
//                                          in the Simulator, `xcrun simctl openurl booted <address>`
//
// The pages report to the server themselves, because Safari's WebDriver does not hand over the console.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { SAFARI_EXPECTED } from "../app/expected.mjs";
import { serveEndless } from "../endless/server.mjs";
import { ISOLATION, staticFiles } from "../serve.mjs";

const BUILT = fileURLToPath(new URL("../../app/dist", import.meta.url));
const PICTURES = fileURLToPath(
  new URL("../../test-results/safari", import.meta.url),
);
const PORT = Number(process.env.SMOKE_PORT ?? 4340);
const ISOLATED = { ...ISOLATION, "Cache-Control": "no-cache" };
/** The built demo, with the probe put first in its page, before connect.js narrows what it may load. */
const demo = staticFiles({
  root: BUILT,
  isolated: true,
  index: true,
  headersOnMissing: true,
  headers: { "Cache-Control": "no-cache" },
  transform: (file, body) =>
    file.endsWith("/index.html")
      ? body
          .toString()
          .replace("<head>", '<head><script src="/__smoke.js"></script>')
      : body,
});
/** The background of the viewer, #15171b, and how far from it a pixel is a point. */
const BACKGROUND = [0x15, 0x17, 0x1b];
const NEAR = 12;

/** Runs in the page before anything else: what it says, and what it shows. */
const PROBE = `{
  const problems = [];
  for (const level of ["error", "warn"]) {
    const original = console[level];
    console[level] = (...parts) => { problems.push(parts.map(String).join(" ")); original.apply(console, parts); };
  }
  addEventListener("error", (event) => problems.push(String(event.message)));
  // When the GPU was last given work, and the size of the canvases then: nothing is drawn at rest.
  let gpu = { submits: 0, at: 0, sizes: "", frames: 0, framedAt: 0, log: [] };
  const sizes = () => [...document.querySelectorAll("canvas")].map((canvas) => canvas.className + ":" + canvas.width + "x" + canvas.height).join(" ");
  if (globalThis.GPUQueue) {
    const submit = GPUQueue.prototype.submit;
    GPUQueue.prototype.submit = function (...work) {
      const shown = document.getElementById("points-shown");
      gpu = { ...gpu, submits: gpu.submits + 1, at: Math.round(performance.now()), sizes: sizes(), shown: (shown?.textContent ?? "") + (shown?.hasAttribute("data-loading") ? " (loading)" : ""), log: [...gpu.log, "submit " + work[0]?.length + "@" + Math.round(performance.now())] };
      return submit.apply(this, work);
    };
    const current = GPUCanvasContext.prototype.getCurrentTexture;
    GPUCanvasContext.prototype.getCurrentTexture = function () {
      gpu = { ...gpu, frames: gpu.frames + 1, framedAt: Math.round(performance.now()), log: [...gpu.log, "frame@" + Math.round(performance.now())] };
      return current.call(this);
    };
  }
  // Which GPU WebGPU offers: the viewer leaves it for WebGL where there is none, or only one the processor draws.
  let adapter = "unknown";
  navigator.gpu?.requestAdapter({ powerPreference: "high-performance" })
    .then((found) => { adapter = found ? JSON.stringify({ ...found.info.toJSON?.() ?? { vendor: found.info.vendor, architecture: found.info.architecture }, fallback: found.info.isFallbackAdapter }) : "none"; })
    .catch((error) => { adapter = "failed: " + error; });
  addEventListener("unhandledrejection", (event) => problems.push("unhandled: " + String(event.reason)));
  const report = () => {
    const viewer = window.viewer;
    const state = {
      page: location.pathname + location.search,
      agent: navigator.userAgent,
      isolated: globalThis.crossOriginIsolated,
      webgpu: "gpu" in navigator,
      adapter,
      onGpu: viewer ? viewer.gpu != null : null,
      shown: document.getElementById("points-shown")?.textContent ?? "",
      loading: document.getElementById("points-shown")?.hasAttribute("data-loading") ?? true,
      fileReady: document.getElementById("file")?.disabled === false,
      gpu: { ...gpu, now: Math.round(performance.now()), sizes: sizes() },
      problems,
    };
    window.smoke = state;
    navigator.sendBeacon("/__report", JSON.stringify(state));
  };
  setInterval(report, 1000);
}`;

const reports = new Map();

function serveDemo() {
  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://localhost").pathname;
    if (path === "/__smoke.js")
      return void response
        .writeHead(200, { ...ISOLATED, "Content-Type": "text/javascript" })
        .end(PROBE);
    if (path === "/__report") {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        let state;
        try {
          state = JSON.parse(body);
        } catch {
          return void response.writeHead(400).end();
        }
        const before = JSON.stringify(reports.get(state.page));
        reports.set(state.page, state);
        if (SERVE_ONLY && before !== JSON.stringify(state))
          console.log(JSON.stringify(state));
        response.writeHead(204).end();
      });
      return;
    }
    demo(request, response);
  });
  return new Promise((resolve) =>
    server.listen(PORT, "0.0.0.0", () => resolve(server)),
  );
}

/** The pixels of a PNG with 8 bits a channel, as Safari's screenshots are. */
function decodePng(bytes) {
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20),
    type = bytes[25];
  const channels = { 2: 3, 6: 4 }[type];
  if (bytes[24] !== 8 || !channels || bytes[28] !== 0)
    throw new Error(
      `a PNG of a kind this does not read: depth ${bytes[24]}, type ${type}`,
    );
  const parts = [];
  for (let at = 8; at < bytes.length;) {
    const length = bytes.readUInt32BE(at),
      kind = bytes.toString("ascii", at + 4, at + 8);
    if (kind === "IDAT") parts.push(bytes.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * channels,
    pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x];
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const corner =
        y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      const paeth = () => {
        const p = left + up - corner,
          a = Math.abs(p - left),
          b = Math.abs(p - up),
          c = Math.abs(p - corner);
        return a <= b && a <= c ? left : b <= c ? up : corner;
      };
      const predicted = [
        0,
        left,
        up,
        (left + up) >> 1,
        filter === 4 ? paeth() : 0,
      ][filter];
      pixels[y * stride + x] = (value + predicted) & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

/** The share of the picture that is not background. What is not opaque is seen over the background, as on the page. */
function covered(png) {
  const { width, height, channels, pixels } = decodePng(png);
  let count = 0;
  for (let i = 0; i < width * height; i++) {
    const at = i * channels;
    const alpha = channels === 4 ? pixels[at + 3] / 255 : 1;
    const away = BACKGROUND.map(
      (background, c) =>
        pixels[at + c] * alpha + background * (1 - alpha) - background,
    );
    if (Math.hypot(...away) >= NEAR) count++;
  }
  return count / (width * height);
}

/** A small client of the W3C WebDriver protocol, which is all safaridriver speaks. */
async function webDriver(port) {
  const call = async (method, path, body) => {
    const response = await fetch(`http://localhost:${port}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    const { value } = await response.json();
    if (value?.error) throw new Error(`${value.error}: ${value.message}`);
    return value;
  };
  for (
    const until = Date.now() + 10_000;
    !(await call("GET", "/status").catch(() => null))?.ready;
  ) {
    if (Date.now() > until) throw new Error("safaridriver did not start");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const { sessionId } = await call("POST", "/session", {
    capabilities: { alwaysMatch: { browserName: "safari" } },
  });
  const session = `/session/${sessionId}`;
  await call("POST", `${session}/window/rect`, { width: 1440, height: 900 });
  return {
    go: (url) => call("POST", `${session}/url`, { url }),
    run: (script, ...args) =>
      call("POST", `${session}/execute/sync`, { script, args }),
    async elementPng(selector) {
      const element = await call("POST", `${session}/element`, {
        using: "css selector",
        value: selector,
      });
      return Buffer.from(
        await call(
          "GET",
          `${session}/element/${Object.values(element)[0]}/screenshot`,
        ),
        "base64",
      );
    },
    close: () => call("DELETE", session),
  };
}

const SERVE_ONLY = process.argv.includes("--serve");

async function main() {
  if (!existsSync(`${BUILT}/index.html`))
    throw new Error("Run npm run build first.");
  const demo = await serveDemo();
  const endless = await serveEndless(PORT + 1);
  const site = `http://localhost:${PORT}`;
  const allPages = [
    { name: "first", path: "/", points: false },
    { name: "sample", path: "/?sample=autzen", points: true },
    {
      name: "webgl",
      path: "/?sample=autzen&renderer=webgl",
      points: true,
      webgl: true,
    },
    {
      name: "link",
      path: `/?file=${encodeURIComponent(`${site}/samples/autzen_trim.las`)}`,
      points: true,
    },
    { name: "netherlands", path: "/?country=netherlands", points: true },
    {
      name: "endless",
      path: `/?octree=${encodeURIComponent(`${endless.url}/brotli/metadata.json`)}`,
      points: true,
    },
  ];
  // SMOKE_ONLY=<name> SMOKE_REPEAT=<n>: one page, n times.
  const pages = allPages
    .filter(
      ({ name }) => !process.env.SMOKE_ONLY || name === process.env.SMOKE_ONLY,
    )
    .flatMap((page) =>
      Array.from({ length: Number(process.env.SMOKE_REPEAT ?? 1) }, () => page),
    );
  if (SERVE_ONLY) {
    console.log(
      `Serving. Open these, and each page's report is printed when it changes:\n${pages.map(({ path }) => site + path).join("\n")}`,
    );
    return;
  }
  const driverPort = PORT + 2;
  const driver = spawn("safaridriver", ["-p", String(driverPort)], {
    stdio: "inherit",
  });
  mkdirSync(PICTURES, { recursive: true });
  const failures = [];
  let safari = null;
  try {
    safari = await webDriver(driverPort);
    for (const { name, path, points, webgl = false } of pages) {
      await safari.go(site + path);
      const state = await settledReport(safari, points, 180_000);
      const wrong = [];
      if (!state) {
        failures.push(`${name}: the page never reported`);
        continue;
      }
      if (
        points ? state.loading || !/^[1-9]/.test(state.shown) : !state.fileReady
      )
        wrong.push(`still not settled after 3 minutes: "${state.shown}"`);
      if (!state.isolated) wrong.push("not cross-origin isolated");
      // Safari 26 has WebGPU: the viewer must draw with it, unless the page asks for WebGL.
      const expected = state.webgpu && !webgl;
      if (state.onGpu !== expected)
        wrong.push(
          `WebGPU ${state.webgpu}, asked ${webgl ? "WebGL" : "the best"}, but drawn ${state.onGpu ? "with" : "without"} WebGPU`,
        );
      const problems = state.problems.filter(
        (text) => !SAFARI_EXPECTED.some((known) => known.test(text)),
      );
      if (problems.length) wrong.push(`console: ${problems.join(" | ")}`);
      let share = null;
      if (points) {
        // SMOKE_PAUSE=<ms>: time to look at Safari's window before the screenshot.
        if (process.env.SMOKE_PAUSE) {
          console.log(`LOOK ${name}`);
          await new Promise((resolve) =>
            setTimeout(resolve, Number(process.env.SMOKE_PAUSE)),
          );
        }
        if (!/^[1-9][\d,]* points? shown$/.test(state.shown))
          wrong.push(`"${state.shown}"`);
        await safari.run(
          'for (const id of ["toolbar", "points-shown", "downloaded", "loading", "status"]) { const e = document.getElementById(id); if (e) e.style.visibility = "hidden"; }',
        );
        // Safari's first screenshot of a WebGPU canvas is often blank, while the window shows the points: captured
        // by macOS on 6 December 2026 during the same visit. The second one has them.
        let png = await safari.elementPng("#viewer canvas:not(.gpu)");
        share = covered(png);
        if (share < 0.01) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          png = await safari.elementPng("#viewer canvas:not(.gpu)");
          share = covered(png);
        }
        writeFileSync(`${PICTURES}/${name}.png`, png);
        if (share < 0.01)
          wrong.push(
            `only ${(share * 100).toFixed(2)}% of the picture is not background; the GPU last drew at ${state.gpu.at} ms (${state.gpu.submits} times), with ${state.gpu.sizes} and "${state.gpu.shown}", now ${state.gpu.now} ms with ${(await safari.run("return window.smoke")).gpu.sizes}`,
          );
      }
      console.log(
        `${wrong.length ? "FAIL" : "ok  "} ${name}: ${state.onGpu ? "WebGPU" : "WebGL"}, isolated ${state.isolated}, ${state.shown || "no points asked"}${share === null ? "" : `, ${(share * 100).toFixed(1)}% covered`}`,
      );
      for (const line of wrong) failures.push(`${name}: ${line}`);
    }
    console.log(
      `Safari: ${(await safari.run("return navigator.userAgent")) ?? ""}`,
    );
  } finally {
    await safari?.close().catch(() => {});
    driver.kill();
    endless.close();
    demo.close();
  }
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exit(1);
  }
  process.exit(0);
}

/** The page's own report, once it is settled: points shown and nothing loading, or only ready for a file. */
async function settledReport(safari, points, timeout) {
  const until = Date.now() + timeout;
  let state = null;
  while (Date.now() < until) {
    state = await safari.run("return window.smoke ?? null");
    const settled = points
      ? state && !state.loading && /^[1-9]/.test(state.shown)
      : state?.fileReady;
    if (settled) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return await safari.run("return window.smoke ?? null");
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return state;
}

await main();
