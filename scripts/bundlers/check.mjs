// Builds a small site with each bundler that the package's README names, from the packed package as npm would give it,
// and converts a file in Chrome with each one. Run before a release, and after changing how the package finds its worker:
//   node scripts/bundlers/check.mjs [name...]   (names: the keys of BUNDLERS)
// Needs the network for npm, and about 400 MB in a temporary directory, which is removed at the end.
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { ISOLATION, listenWith, staticFiles } from "../../e2e/serve.mjs";

const root = resolve(import.meta.dirname, "../..");
const sample = readFileSync(join(root, "e2e/fixtures/format1.laz"));
/** The LAS header's count of points. */
const POINTS = sample.readUInt32LE(107);

const page = (scripts) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>check</title></head><body>${scripts}</body></html>`;

/** Step 2 of the README, as it is written there, for sites that serve `public/`. */
const COPY_WASM = `node -e "require('fs').cpSync('node_modules/potree-converter-web/wasm', 'public/wasm', { recursive: true })"`;

const VITE_PAGE = page(`<script type="module" src="/entry.js"></script>`);
const NEXT_PAGES = {
  "app/layout.js": `export default function Layout({ children }) { return <html><body>{children}</body></html>; }`,
  "app/page.js": `"use client";\nimport { useEffect } from "react";\nexport default function Page() { useEffect(() => { import("../entry.js"); }, []); return null; }`,
};

/** Each as the package's README says to set it up. */
const BUNDLERS = {
  vite: {
    deps: ["vite@8"],
    files: { "index.html": VITE_PAGE },
    build: [["npx", "vite", "build"]],
    out: "dist",
  },
  vite7: {
    deps: ["vite@7"],
    files: { "index.html": VITE_PAGE },
    build: [["npx", "vite", "build"]],
    out: "dist",
  },
  webpack: {
    deps: ["webpack@5", "webpack-cli"],
    files: {
      "webpack.config.js": `export default { mode: "production", entry: "./entry.js", output: { path: new URL("./dist", import.meta.url).pathname, filename: "main.js" } };`,
      "dist/index.html": page(`<script src="/main.js"></script>`),
    },
    build: [["npx", "webpack"]],
    out: "dist",
  },
  next: {
    deps: ["next@16", "react@19", "react-dom@19"],
    files: {
      "next.config.mjs": `export default { output: "export" };`,
      ...NEXT_PAGES,
    },
    build: [["npx", "next", "build"]],
    out: "out",
  },
  // Their development servers, which a developer opens first. Only the headers are set.
  "vite-dev": {
    deps: ["vite@8"],
    files: {
      "index.html": VITE_PAGE,
      "vite.config.js": `export default { server: { headers: ${JSON.stringify(ISOLATION)} } };`,
    },
    dev: ["npx", "vite", "--strictPort", "--port"],
  },
  // Vite 7 and earlier take the package into their own cache, away from its worker, unless told not to.
  "vite7-dev": {
    deps: ["vite@7"],
    files: {
      "index.html": VITE_PAGE,
      "vite.config.js": `export default { optimizeDeps: { exclude: ["potree-converter-web"] }, server: { headers: ${JSON.stringify(ISOLATION)} } };`,
    },
    dev: ["npx", "vite", "--strictPort", "--port"],
  },
  "next-dev": {
    deps: ["next@16", "react@19", "react-dom@19"],
    files: {
      "next.config.mjs": `export default { async headers() { return [{ source: "/:path*", headers: ${JSON.stringify(Object.entries(ISOLATION).map(([key, value]) => ({ key, value })))} }]; } };`,
      ...NEXT_PAGES,
    },
    dev: ["npx", "next", "dev", "--port"],
  },
  esbuild: {
    deps: ["esbuild"],
    files: {
      "worker.js": `import "potree-converter-web/worker";`,
      "dist/index.html": page(
        `<script>globalThis.workerUrl = "/worker.js";</script><script type="module" src="/main.js"></script>`,
      ),
    },
    build: [
      [
        "npx",
        "esbuild",
        "entry.js",
        "--bundle",
        "--format=esm",
        "--outfile=dist/main.js",
      ],
      [
        "npx",
        "esbuild",
        "worker.js",
        "--bundle",
        "--format=esm",
        "--outfile=dist/worker.js",
      ],
    ],
    out: "dist",
  },
};

const run = (command, args, cwd) =>
  execFileSync(command, args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });

/** Serves a directory with the two headers the converter needs. */
const serve = (dir) =>
  listenWith(
    staticFiles({ root: dir, isolated: true, index: true }),
    0,
    "127.0.0.1",
  );

async function check(browser, name, tarball, work) {
  const { deps, files, build = [], out = "public", dev } = BUNDLERS[name];
  const dir = join(work, name);
  mkdirSync(dir);
  cpSync(join(import.meta.dirname, "entry.js"), join(dir, "entry.js"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: `check-${name}`,
      private: true,
      type: "module",
      scripts: { "copy-wasm": COPY_WASM },
    }),
  );
  for (const [path, text] of Object.entries(files)) {
    const target = join(dir, path);
    mkdirSync(resolve(target, ".."), { recursive: true });
    writeFileSync(target, text);
  }
  run(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--loglevel=error",
      tarball,
      ...deps,
    ],
    dir,
  );
  const version = JSON.parse(
    readFileSync(
      join(dir, "node_modules", deps[0].replace(/@[^@]*$/, ""), "package.json"),
      "utf8",
    ),
  ).version;
  run("npm", ["run", "--silent", "copy-wasm"], dir);
  for (const [command, ...args] of build) run(command, args, dir);
  // A build's own output is served: the wasm directory goes there as well.
  if (out !== "public")
    cpSync(join(dir, "public/wasm"), join(dir, out, "wasm"), {
      recursive: true,
    });
  let server;
  let context;
  try {
    server = dev ? await startDev(dev, dir) : await serve(join(dir, out));
    context = await browser.newContext();
    const tab = await context.newPage();
    const problems = [];
    tab.on("pageerror", (error) => problems.push(String(error)));
    // A file that is missing, or a worker that fails, may show only here.
    tab.on("console", (message) => {
      const { url } = message.location();
      // The browser asks for an icon by itself.
      if (message.type() === "error" && !url.endsWith("/favicon.ico"))
        problems.push(`${message.text()} ${url}`);
    });
    await tab.goto(`http://localhost:${server.address().port}/`, {
      timeout: 60_000,
    });
    await tab.waitForFunction(
      () => typeof globalThis.check === "function",
      null,
      { timeout: 60_000 },
    );
    const points = await tab.evaluate(
      (bytes) => globalThis.check(bytes),
      [...sample],
    );
    if (points !== POINTS)
      throw new Error(`${points} points instead of ${POINTS}`);
    if (problems.length) throw new Error(problems.join("\n"));
    return version;
  } finally {
    await context?.close();
    server?.close();
  }
}

/** A development server on a free port, ready once it answers. Stopped with its children. */
async function startDev([command, ...args], dir) {
  const port = await new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
  // In a group of its own, so that its children stop with it.
  const child = spawn(command, [...args, String(port)], {
    cwd: dir,
    stdio: "ignore",
    detached: true,
  });
  let failure = null;
  child.on("error", (error) => (failure = error));
  const stop = () => {
    running.delete(stop);
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {}
  };
  running.add(stop);
  for (const until = Date.now() + 60_000; ;) {
    if (
      await fetch(`http://localhost:${port}/`).then(
        (answer) => answer.ok,
        () => false,
      )
    )
      break;
    if (Date.now() > until || child.exitCode !== null || failure) {
      stop();
      throw new Error(`${command} ${args.join(" ")} did not start`);
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  return { address: () => ({ port }), close: stop };
}

const asked = process.argv.slice(2);
const names = asked.length ? asked : Object.keys(BUNDLERS);
const unknown = names.filter((name) => !(name in BUNDLERS));
if (unknown.length)
  throw new Error(
    `Unknown: ${unknown.join(", ")}. Known: ${Object.keys(BUNDLERS).join(", ")}`,
  );

/** Development servers still running, stopped also when the run is interrupted. */
const running = new Set();
const work = mkdtempSync(join(tmpdir(), "bundlers-"));
const cleanUp = () => {
  for (const stop of running) stop();
  rmSync(work, { recursive: true, force: true });
};
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    cleanUp();
    process.exit(130);
  });
}
const browser = await chromium.launch({
  channel: process.env.E2E_CHANNEL ?? "chrome",
});
let failed = 0;
try {
  run(
    "npm",
    [
      "pack",
      "--silent",
      "--pack-destination",
      work,
      "-w",
      "packages/converter",
    ],
    root,
  );
  const tarball = join(
    work,
    readdirSync(work).find((file) => file.endsWith(".tgz")),
  );
  for (const name of names) {
    const started = Date.now();
    try {
      const version = await check(browser, name, tarball, work);
      console.log(
        `ok   ${name} ${version} (${Math.round((Date.now() - started) / 1000)} s)`,
      );
    } catch (error) {
      failed++;
      console.log(
        `FAIL ${name}: ${(error.stderr || error.message || String(error)).trim().split("\n").slice(-15).join("\n")}`,
      );
    }
  }
} finally {
  await browser.close();
  cleanUp();
}
process.exitCode = failed ? 1 : 0;
