// Mutation testing of the code the unit tests (vitest.config.ts) are meant to
// cover: `npm run test:mutation`. Needs `npm run build` first, like `npm test`.

// Left out of packages/converter: what runs only in a browser, against OPFS,
// workers or the wasm module, and has no unit test (the e2e tests cover it);
// the generated mark; and files holding only types or re-exports.
const converterOnlyInBrowser = [
  "index.ts",
  "octrees.ts",
  "octreeRequestManager.ts",
  "storage/opfs.ts",
  "storage/catalog.ts",
  "storage/staging.ts",
  "storage/lockedFolders.ts",
  "worker/converter.worker.ts",
  "worker/converterMark.ts",
  "worker/memoryOutput.ts",
  "worker/messages.ts",
].map((file) => `!packages/converter/src/${file}`);

// In app/src, the modules whose code a test in app/test runs. Left out: those
// a test imports only as types (gpuCull.ts, openCloud.ts) or only for one
// constant (gpu/shaders.ts for GRADIENT_STEPS, backends/drawingBackend.ts for
// BACKGROUND), as their code is shader text or drawing that needs WebGPU or
// WebGL; and the rest of app/src (the page, the potree-core glue, the
// workers), which runs only in a browser and is covered by the e2e tests.
const appWithUnitTests = [
  "country/countryFiles.ts",
  "country/countryList.ts",
  "country/countryOctree.ts",
  "country/fileTable.ts",
  "country/nearby.ts",
  "country/nodeCache.ts",
  "country/usedPart.ts",
  "net/range.ts",
  "net/readPart.ts",
  "points/attributeLayout.ts",
  "points/compact.ts",
  "points/decoder.ts",
  "points/frame.ts",
  "points/pointSample.ts",
  "saveOctree.ts",
  "ui/format.ts",
  "viewer/appearance/colours.ts",
  "viewer/appearance/pointDiscs.ts",
  "viewer/appearance/surfaceDensity.ts",
  "viewer/camera/cameraMotion.ts",
  "viewer/camera/flight.ts",
  "viewer/camera/framing.ts",
  "viewer/camera/navigation.ts",
  "viewer/camera/projection.ts",
  "viewer/camera/stillness.ts",
  "viewer/cloudOverview.ts",
  "viewer/device.ts",
  "viewer/gpu/drawnTable.ts",
  "viewer/gpu/gpuDrawing.ts",
  "viewer/gpu/gpuPace.ts",
  "viewer/gpu/gpuPicture.ts",
  "viewer/gpu/gpuPoints.ts",
  "viewer/gpu/gpuRenderer.ts",
  "viewer/gpu/pagePool.ts",
  "viewer/nodes/decoderPool.ts",
  "viewer/nodes/hierarchyPiece.ts",
  "viewer/nodes/nodeChooser.ts",
  "viewer/nodes/nodeGeometry.ts",
  "viewer/nodes/nodeLoader.ts",
  "viewer/nodes/nodeMemory.ts",
  "viewer/nodes/nodePoints.ts",
  "viewer/nodes/nodeTree.ts",
  "viewer/octreeFiles.ts",
  "viewer/picking/exactPoint.ts",
  "viewer/picking/inOrder.ts",
  "viewer/picking/nearRay.ts",
  "viewer/picking/pickPoint.ts",
  "viewer/quality.ts",
].map((file) => `app/src/${file}`);

/** @type {import("@stryker-mutator/api/core").PartialStrykerOptions} */
export default {
  testRunner: "vitest",
  vitest: { configFile: "vitest.config.ts" },
  mutate: [
    "packages/converter/src/**/*.ts",
    ...converterOnlyInBrowser,
    ...appWithUnitTests,
  ],
  // The Mac is shared: half its cores.
  concurrency: 6,
  // Only mutants whose code or tests changed run again.
  incremental: true,
  incrementalFile: "reports/stryker-incremental.json",
  ignorePatterns: [
    "native",
    // The unit tests read e2e/fixtures and app/public/countries.
    "/e2e/*",
    "!/e2e/fixtures",
    "build",
    "target",
    "docs",
    "/app/public/*",
    "!/app/public/countries",
    "app/dist",
    "test-results",
    "playwright-report",
    "reports",
  ],
  reporters: ["clear-text", "progress", "html", "json"],
  htmlReporter: { fileName: "reports/mutation/mutation.html" },
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  tempDirName: ".stryker-tmp",
  cleanTempDir: "always",
};
