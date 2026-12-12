import { defineConfig } from "@playwright/test";

/** Chrome itself, not Playwright's Chromium: the converter depends on the browser's storage and threads. */
const channel = process.env.E2E_CHANNEL ?? "chrome";

/** The demo's port; the library's harness takes the next one. Set it to test two checkouts at once. */
const port = Number(process.env.E2E_PORT ?? 4173);
const [app, library] = [
  `http://localhost:${port}`,
  `http://localhost:${port + 1}`,
];

export default defineConfig<{ webgl: boolean }>({
  testDir: "e2e",
  // A machine without a GPU, like GitHub's, draws the app with its processor and needs far longer.
  timeout: process.env.CI ? 300_000 : 120_000,
  expect: { timeout: process.env.CI ? 60_000 : 5_000 },
  // One conversion already uses every core.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: { trace: "retain-on-failure" },
  projects: [
    {
      name: "library",
      testMatch: "library/**/*.spec.ts",
      use: { channel, baseURL: library },
    },
    {
      name: "app",
      testMatch: "app/**/*.spec.ts",
      use: { channel, baseURL: app },
    },
    // A second time as in a browser without WebGPU. GitHub's machines have none anyway.
    ...(process.env.CI
      ? []
      : [
          {
            name: "app-webgl",
            testMatch: "app/**/*.spec.ts",
            use: { channel, baseURL: app, webgl: true },
          },
        ]),
    // The engines of Firefox and Safari, as Playwright builds them. Alone: --project='*firefox' or --project='*webkit'.
    ...(["firefox", "webkit"] as const).flatMap((browserName) => [
      {
        name: `library-${browserName}`,
        testMatch: "library/**/*.spec.ts",
        use: { browserName, baseURL: library },
      },
      {
        name: `app-${browserName}`,
        testMatch: "app/**/*.spec.ts",
        use: { browserName, baseURL: app },
      },
    ]),
  ],
  webServer: [
    {
      command: "node e2e/harness/server.mjs",
      env: { PORT: String(port + 1) },
      url: `${library}/e2e/harness/index.html`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npm run preview -w app -- --port ${port}`,
      url: `${app}/`,
      reuseExistingServer: !process.env.CI,
    },
  ],
});
