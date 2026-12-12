import type {
  Fixtures,
  LaunchOptions,
  Page,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
} from "@playwright/test";
import {
  countResources,
  MEASURING,
  type Window,
} from "../endless/resources.js";
import { serveEndless } from "../endless/server.mjs";
import { App } from "./app.js";
import { test as base } from "./renderer.js";

type Endless = Awaited<ReturnType<typeof serveEndless>>;

export const test = base.extend<{ endless: Endless }>({
  endless: async ({}, use) => {
    const endless = await serveEndless();
    await use(endless);
    endless.close();
  },
});
/** For `test.use`, which only works in the file of the tests. */
export const SMALL_PHONE = {
  // The flag is Chrome's; Firefox has no mobile mode, so there it is a small window with touch.
  launchOptions: [
    async (
      { browserName }: { browserName: string },
      use: (options: LaunchOptions) => Promise<void>,
    ) => use(browserName === "chromium" ? { args: MEASURING } : {}),
    { scope: "worker" },
  ],
  isMobile: async ({ browserName }, use) => use(browserName !== "firefox"),
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  hasTouch: true,
} satisfies Fixtures<
  PlaywrightTestOptions & PlaywrightWorkerOptions,
  PlaywrightWorkerArgs & PlaywrightWorkerOptions
>;

/** A phone with 2 GB, whose limits a short flight reaches. Resolves once the cloud draws its first nodes. */
export async function openOnSmallPhone(
  page: Page,
  address: string,
): Promise<App> {
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, "deviceMemory", {
      get: () => 2,
    }),
  );
  await countResources(page);
  await page.goto(`/?octree=${encodeURIComponent(address)}`);
  await page.waitForFunction(
    () =>
      (window as unknown as Partial<Window>).viewer?.shown?.open.drawn.length,
  );
  return new App(page);
}
