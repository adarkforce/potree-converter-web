# Contributing

Thank you for helping. Bug reports with a file that shows the problem are the most useful thing you can send.

## Set-up

```bash
nvm use            # Node 22, from .nvmrc
npm ci
npm run build      # the package, then the demo
npm run preview    # the demo on http://localhost:4173
```

Before a pull request:

```bash
npm run check                         # types, formatting and unit tests
npx playwright install chrome firefox webkit
npm run test:e2e -- --project=app     # the demo in Chrome; --project=library for the package
```

The end-to-end tests reuse a server already running on ports 4173 and 4174, without building again: rebuild first, or use `E2E_PORT=4300 npm run test:e2e`. The whole suite takes about 25 minutes in Chrome. Real Safari: `npm run test:safari`.

## How the repository is laid out

- `packages/converter`: the npm package. Its public API is `src/index.ts`.
- `native/`: the C++ glue and a changed copy of PotreeConverter. Every difference from upstream is listed in `native/third_party/PotreeConverter/CHANGES.md`.
- `packages/converter/wasm`: the compiled modules, committed, so that the C++ toolchain is needed only to change the converter (Emscripten 7.0.0, then `npm run build:wasm`). Commit them together with the C++ that made them. `scripts/verify-wasm.sh` builds them again with that toolchain and checks that they are the same.
- `app/`: the demo and its viewer. `native/points` is the Rust decoder its workers read points with (`scripts/build-points.sh`).
- `e2e/`: Playwright tests. `docs/`: measurements, comparisons and decisions.

[AGENTS.md](AGENTS.md) has the longer map, and the rules the code does not enforce.

## What a change needs

- A change to the converter needs a test in `e2e/library` that compares the points with the source, not only their count.
- A number in a README comes from a measurement, with the machine, the browser and the number of runs.
- Anything new that ships (a library, a sample file) goes into `THIRD_PARTY_NOTICES.md`.
- Nothing heavy runs on the page's thread: conversion, decoding and storage stay in workers.

## Mutation testing

Coverage shows where tests are missing; whether they check anything is shown by mutation testing. `npm run test:mutation`, after `npm run build`, changes the code the unit tests cover one small piece at a time and counts the changes no test notices (`stryker.config.mjs` says what it leaves out and why; the report is `reports/mutation/mutation.html`). A full run took 12 minutes, measured once on 12 December 2026 on an Apple M2 Pro (12 cores, 32 GB, Node 24) with 6 test processes; later runs test again only what changed. That day the tests caught 75% of 6,482 changes, and 95% of those in code the unit tests reach. By folder: converter `las` 98%, `storage` 99%, the package root 42% and `worker` 38% (mostly code that runs only in a browser worker; 90% and 94% of what the tests reach); demo `country` 96%, `net` 95%, `points` 95%, `viewer/nodes` 94%, `viewer/picking` 97%, `viewer/appearance` 92%, `viewer/gpu` 63% and `viewer/camera` 50% (WebGPU and DOM code without unit tests; 93% and 92% of what the tests reach). The 258 changes that survive are listed by file and kind, with the reason for each kind (one kind per file, with exceptions for some lines; not a verdict per change), in [docs/mutation-survivors.md](docs/mutation-survivors.md). A change that makes a new one survive needs a test, or a line in that review.

## Scope

The project converts and shows point clouds. Processing tools (classification, filters, meshing) are out of scope: they belong in a project built on top of it.
