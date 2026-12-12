import { defineConfig } from "vitest/config";

// The browser tests are Playwright's (playwright.config.ts).
export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "app/test/**/*.test.ts"],
    // Under mutation testing (stryker.config.mjs) the instrumented code counts
    // every mutant it passes, and the longest tests take many times longer.
    testTimeout: process.env.STRYKER_MUTATOR_WORKER ? 120_000 : 5_000,
  },
});
