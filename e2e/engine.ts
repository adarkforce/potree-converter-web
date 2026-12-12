import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserContext, test as base } from "@playwright/test";

/**
 * Playwright's contexts keep nothing on disk, like private windows, and WebKit then refuses the private file storage
 * (OPFS) that the converter writes to: `getDirectory()` fails with an UnknownError, and the app says so. Safari's
 * ordinary windows have it. In WebKit each test gets a profile of its own on disk instead. That profile does not hold
 * the private file storage, which WebKit keeps for every profile in ~/Library/WebKit/org.webkit.Playwright: the site
 * is emptied before each test.
 */
export const test = base.extend({
  context: async (
    {
      context,
      browserName,
      playwright,
      baseURL,
      viewport,
      isMobile,
      hasTouch,
      deviceScaleFactor,
      headless,
    },
    use,
  ) => {
    if (browserName !== "webkit") return use(context);
    const profile = mkdtempSync(join(tmpdir(), "potree-webkit-"));
    const own = await playwright.webkit.launchPersistentContext(profile, {
      headless,
      viewport,
      isMobile,
      hasTouch,
      ...(baseURL && { baseURL }),
      ...(deviceScaleFactor && { deviceScaleFactor }),
    });
    if (baseURL) await empty(own, baseURL);
    await use(own);
    await own.close();
    rmSync(profile, { recursive: true, force: true });
  },
});

/** Removes what earlier tests left on this site: the private file storage, cached responses and local storage. */
async function empty(context: BrowserContext, site: string): Promise<void> {
  const page = await context.newPage();
  const blank = new URL("/__empty__", site).href;
  // A page of the site that runs nothing of the app.
  await page.route(blank, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>empty</title>",
    }),
  );
  await page.goto(blank);
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const name of (
      root as unknown as { keys(): AsyncIterable<string> }
    ).keys())
      await root.removeEntry(name, { recursive: true });
    for (const name of await caches.keys()) await caches.delete(name);
    localStorage.clear();
  });
  await page.close();
}

// Their words live in app/expected.mjs, which the Safari smoke test reads too.
export { AUTOMATION_WARNING, ENGINE_WARNING } from "./app/expected.mjs";
