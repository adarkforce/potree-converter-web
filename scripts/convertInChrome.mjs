// The steps that the scripts share to convert a file in real Chrome with the harness page (e2e/harness): serve the
// repository, start Chrome with a profile of its own, open the page and hand it the file to convert.
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

/** Starts e2e/harness/server.mjs on this port, and resolves to it when it says it listens. Stop it with `kill()`. */
export async function startHarnessServer(port) {
  const server = spawn("node", [join(root, "e2e/harness/server.mjs")], {
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  // A server that stops before it answers (its port taken, say) ends the wait with an error, not forever.
  await new Promise((ready, failed) => {
    server.stdout.once("data", ready);
    server.once("exit", (code) =>
      failed(new Error(`the harness server stopped first, code ${code}`)),
    );
  });
  return server;
}

/** Chrome with its files in `profile`, so that what it stores (the octree in OPFS) can be read back from there. */
export const launchChrome = (profile, args = []) =>
  chromium.launchPersistentContext(profile, {
    channel: "chrome",
    headless: true,
    args,
  });

/**
 * Opens the harness page in this context and gives it `file` as the input #source: harness.convert(...) reads it there.
 * `beforeLoad(page)` runs first, for what has to be in place before the page's scripts start.
 */
export async function openHarness(context, { port, file, beforeLoad }) {
  const page = await context.newPage();
  await beforeLoad?.(page);
  await page.goto(`http://localhost:${port}/e2e/harness/index.html`);
  await page.waitForSelector("html[data-ready]", { state: "attached" });
  await page.evaluate(() =>
    document.body.append(
      Object.assign(document.createElement("input"), {
        type: "file",
        id: "source",
      }),
    ),
  );
  await page.setInputFiles("#source", resolve(file));
  return page;
}
