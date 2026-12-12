// Converts one file in Chrome as the package does, says how long it took, and can leave the octree on disk and
// profile every thread of the conversion. Its counterpart is the native build (native/native.cmake).
//
//   npm run build
//   node scripts/native/chrome.mjs FILE.laz [--keep=DIRECTORY] [--runs=3] [--profile=PROFILE.json]
//
// --profile samples the JavaScript and wasm of all workers through the DevTools protocol and prints the functions
// with the most time of their own. Names need a module built with --profiling-funcs.
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  launchChrome,
  openHarness,
  startHarnessServer,
} from "../convertInChrome.mjs";

const [file, ...flags] = process.argv.slice(2);
if (!file)
  throw new Error(
    "usage: chrome.mjs FILE.laz [--keep=DIRECTORY] [--runs=N] [--profile=PROFILE.json]",
  );
const option = (name) =>
  flags.find((flag) => flag.startsWith(`--${name}=`))?.slice(name.length + 3);
const keep = option("keep");
const runs = Number(option("runs") ?? 1);
const profileFile = option("profile");
const port = 4191;
const debugPort = 9339;

/** CPU seconds of all of Chrome's processes for this profile: less disturbed than wall time by other load. */
function cpuSeconds(profile) {
  const pids = execFileSync("pgrep", ["-f", "--", profile])
    .toString()
    .trim()
    .split("\n");
  const times = execFileSync("ps", ["-o", "time=", "-p", pids.join(",")])
    .toString()
    .trim()
    .split("\n");
  return times.reduce(
    (sum, time) =>
      sum +
      time
        .trim()
        .split(":")
        .reduce((total, part) => total * 60 + Number(part), 0),
    0,
  );
}

/** Chrome keeps the octree's files under numbers: they are told apart by their size. */
function takeOctree(profile, files, directory) {
  const stored = readdirSync(join(profile, "Default/File System"), {
    recursive: true,
  }).map((name) => join(profile, "Default/File System", name));
  const sizeOf = (path) => statSync(path, { throwIfNoEntry: false })?.size;
  mkdirSync(directory, { recursive: true });
  for (const { path, size } of files) {
    const found = stored.filter((candidate) => sizeOf(candidate) === size);
    if (found.length !== 1)
      throw new Error(`${found.length} files could be ${path}`);
    renameSync(found[0], join(directory, path));
  }
}

/** The page and every worker, nested ones too, sampled from soon after it starts. */
async function startProfiling() {
  const { webSocketDebuggerUrl } = await (
    await fetch(`http://127.0.0.1:${debugPort}/json/version`)
  ).json();
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((open) =>
    socket.addEventListener("open", open, { once: true }),
  );
  let next = 0;
  const waiting = new Map();
  const sessions = new Map();
  const send = (method, params = {}, sessionId) =>
    new Promise((done, failed) => {
      const id = ++next;
      waiting.set(id, { done, failed });
      socket.send(
        JSON.stringify({
          id,
          method,
          params,
          ...(sessionId ? { sessionId } : {}),
        }),
      );
    });
  const follow = async (sessionId) => {
    await send("Profiler.enable", {}, sessionId);
    await send("Profiler.setSamplingInterval", { interval: 1000 }, sessionId);
    await send("Profiler.start", {}, sessionId);
  };
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (process.env.CDP_DEBUG && message.method)
      console.error(message.method, message.params?.targetInfo?.type ?? "");
    if (message.id && waiting.has(message.id)) {
      const { done, failed } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) failed(new Error(`${message.error.message}`));
      else done(message.result);
    } else if (
      message.method === "Target.targetCreated" &&
      message.params.targetInfo.type === "worker"
    ) {
      // Auto-attach from the page misses the workers that the page's workers start: each is attached from here.
      send("Target.attachToTarget", {
        targetId: message.params.targetInfo.targetId,
        flatten: true,
      }).catch(() => {});
    } else if (message.method === "Target.attachedToTarget") {
      const { sessionId, targetInfo } = message.params;
      sessions.set(sessionId, targetInfo);
      follow(sessionId).catch((error) =>
        console.error(`not followed: ${targetInfo.type} ${error.message}`),
      );
    }
  });
  await send("Target.setDiscoverTargets", { discover: true });
  const { targetInfos } = await send("Target.getTargets");
  const pageTarget = targetInfos.find(
    (target) => target.type === "page" && target.url === "about:blank",
  );
  const { sessionId } = await send("Target.attachToTarget", {
    targetId: pageTarget.targetId,
    flatten: true,
  });
  sessions.set(sessionId, pageTarget);
  await follow(sessionId);
  return async function stop() {
    const profiles = [];
    console.error(
      `following ${[...sessions.values()].map((target) => target.type).join(", ")}`,
    );
    for (const [id, target] of sessions) {
      try {
        const { profile } = await send("Profiler.stop", {}, id);
        profiles.push({ target: target.type, url: target.url, profile });
      } catch {
        /* a worker that has ended */
      }
    }
    socket.close();
    return profiles;
  };
}

/** Time of their own, in samples, by function, over all threads. Idle threads wait in "(idle)" or Atomics.wait. */
function hottest(profiles) {
  const byName = new Map();
  let total = 0;
  for (const { profile } of profiles) {
    const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
    for (const id of profile.samples) {
      const { functionName, url } = nodes.get(id).callFrame;
      const name = functionName || `(anonymous ${url.split("/").pop()})`;
      byName.set(name, (byName.get(name) ?? 0) + 1);
      total++;
    }
  }
  const resting = new Set([
    "(idle)",
    "(program)",
    "(garbage collector)",
    "wait",
    "Atomics.wait",
    "(root)",
  ]);
  const working = [...byName].filter(([name]) => !resting.has(name));
  const busy = working.reduce((sum, [, count]) => sum + count, 0);
  return {
    total,
    busy,
    rows: working.sort((a, b) => b[1] - a[1]).slice(0, 40),
  };
}

const server = await startHarnessServer(port);
try {
  for (let run = 1; run <= runs; run++) {
    const profile = mkdtempSync(join(tmpdir(), "native-chrome-"));
    const context = await launchChrome(
      profile,
      profileFile ? [`--remote-debugging-port=${debugPort}`] : [],
    );
    try {
      let stop = null;
      const page = await openHarness(context, {
        port,
        file,
        beforeLoad: async (opened) => {
          stop = profileFile ? await startProfiling() : null;
          // A worker that has ended takes its profile with it: the library's are ended after the profiles are taken.
          if (stop)
            await opened.addInitScript(() => {
              const terminate = Worker.prototype.terminate;
              window.endWorkers = [];
              Worker.prototype.terminate = function () {
                window.endWorkers.push(() => terminate.call(this));
              };
            });
        },
      });
      const cpuBefore = cpuSeconds(profile);
      const result = await page.evaluate(async () => {
        await harness.converter.checkSupport();
        const converted = await harness.convert(
          document.querySelector("#source").files[0],
        );
        return {
          ...converted,
          cores: navigator.hardwareConcurrency,
          deviceMemory: navigator.deviceMemory,
          log: harness.log.filter((line) =>
            /threads|wasm\d\d|Octree:|duration|pool|exhausted/i.test(line),
          ),
        };
      });
      if (result.error) throw new Error(result.error);
      const cpu = cpuSeconds(profile) - cpuBefore;
      console.log(
        `run ${run}: ${(result.ms / 1000).toFixed(2)} s, CPU ${cpu.toFixed(1)} s, ${result.cores} cores, deviceMemory ${result.deviceMemory} GB. ${result.log.join(" | ")}`,
      );
      if (stop) {
        const profiles = await stop();
        await page.evaluate(() => window.endWorkers.forEach((end) => end()));
        writeFileSync(profileFile, JSON.stringify(profiles));
        const { total, busy, rows } = hottest(profiles);
        console.log(
          `${profiles.length} threads, ${total} samples, ${busy} busy`,
        );
        for (const [name, count] of rows)
          console.log(
            `${((100 * count) / busy).toFixed(1).padStart(6)}% of busy  ${String(count).padStart(8)}  ${name}`,
          );
      }
      if (keep && run === runs) takeOctree(profile, result.files, keep);
    } finally {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    }
  }
} finally {
  server.kill();
}
