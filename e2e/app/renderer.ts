import { test as base } from "../engine.js";

/** `webgl`: as in a browser without WebGPU. Without it, what draws is what the browser has. */
export const test = base.extend<{ webgl: boolean }>({
  webgl: [false, { option: true }],
  page: async ({ page, webgl }, use) => {
    if (webgl)
      await page.addInitScript(() =>
        Object.defineProperty(Navigator.prototype, "gpu", {
          get: () => undefined,
        }),
      );
    await use(page);
  },
});
