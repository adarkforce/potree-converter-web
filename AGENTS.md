# potree-converter-web

PotreeConverter 2 compiled to WebAssembly, as an npm package, and a demo that converts and shows LAS/LAZ files in one static page. For web developers who show point clouds and do not want a conversion server. Success: people use the package. It converts and shows, nothing else: processing tools stay out.

## Commands

```bash
npm ci                        # in each new worktree too, or every library e2e times out
npm run build                 # package (tsc), then demo (vite)
npm run typecheck && npm test # quick checks
npm run test:mutation         # after a build: which changes the unit tests miss; survivors sorted by kind, per file, in docs/mutation-survivors.md
npm run test:e2e              # needs a finished build, Chrome, and `npx playwright install firefox webkit`; -- --project=library | app | '*firefox' | '*webkit'
npm run test:safari           # real Safari, after a build: Safari > Settings > Developer > Allow remote automation. -- --serve for the iOS Simulator
npm run dev                   # demo on http://localhost:4173, with the headers
npm run build:wasm            # only after changing native/; needs Emscripten 7.0.0 on PATH, Python 3.10+
npm run build:native          # build/native/PotreeConverter, for macOS and Linux; needs CMake and Ninja
```

`npm run preview` and the e2e servers use ports 4173 and 4174, and are reused when already running: rebuild before testing. `E2E_PORT=4300 npm run test:e2e` uses others.

## Where things are

- `native/`: our C++ glue, and `third_party/PotreeConverter`, a changed copy of upstream whose `CHANGES.md` must list every difference that matters. `native/native.cmake` builds the same copy natively: with the browser's `--threads` and `--memory-limit` it gives the same points (`scripts/native/`: `chrome.mjs`, `compare.mjs`, `several-files.mjs`).
- `packages/converter/src`: the public API is `index.ts`. `las/` reads LAS and LAZ headers; `worker/` runs one conversion; `storage/` owns OPFS (`budget.ts`: room needed; `lockedFolders.ts`: temporary folders and their sweep); `hierarchy.ts` owns the layout of hierarchy.bin. The `internal/` subpaths are for this repository's demo, not public API.
- `packages/converter/wasm`: compiled modules, committed. Rebuild and commit them together with the C++, and with `converterMark.ts`, which the build writes.
- `native/points` (Rust, SIMD) and `app/src/points`: the decoder the viewer's workers make points with. `scripts/build-points.sh` builds `points.wasm`, committed with the list of its sources: rebuild both after changing a source, nothing else compares them. `decoder.ts` mirrors the memory layout of `lib.rs`. The decoder was called the kernel before 12 December 2026; decision records keep that word.
- `app/vendor`: potree-core built from an upstream commit and one patch by `scripts/build-potree-core.sh`, which says why and when to drop it.
- `app/src/net`: all reading of parts of a file over the network.
- `app/src/viewer`: potree-core chooses the nodes to draw; loading and eviction are ours (`nodes/`), within `device.ts`. `/?octree=<address>` opens an octree from a server.
- `app/src/viewer/gpu`: the WebGPU renderer. The page then has only a sample of each node: whatever needs all points asks the GPU (`gpuPick.ts`). Nothing is drawn at rest, so a new thing that changes the picture has to be noticed in `GpuPicture.draw` (`gpuPicture.ts`). `/?renderer=webgl` forces the other renderer, which every test goes through too (project `app-webgl`).
- `app/src/country`: `/?country=netherlands`, `denmark`, `switzerland`, thousands of COPC files read as one octree. `scripts/country/country.py` writes the list (`app/public/countries/<country>.bin`; recompress a list, never regenerate it to change its encoding), `samples.ts` has its entry, `connect.js` the sites. A country goes in only after its licence, CORS, Range requests and coordinates are checked on real files.
- `app/src/conversion/download.ts`: opens `/?file=<address>` into OPFS. `app/public/connect.js` decides which sites a page may read from, by its own address, so a pasted link opens a new page.
- `e2e/`: `harness` serves the package with no bundler (`octree.js` compares an octree with its source); `endless` computes an octree of 4.4e15 points, for the limits; `navvis` is a client written from NavVis's guide (`docs/navvis-compatibility.md`); `fixtures/country*` are made by `make_country.py`, and making them again changes bytes that `decoder.test.ts` reads at fixed places.

## Before a release

- `scripts/country/answer-times.mjs`: fails when S3 answers later than `ANSWER_MS`.
- `scripts/bundlers/check.mjs` (also after changing how the package finds its worker): converts a file through each bundler the package README names; the README follows its result.
- Check which web APIs would help, in MDN's compatibility data, and write it in `docs/web-apis.md`. Adopt one only for a measured gain or a step less for the person, with a fallback.

## Rules the code does not enforce

- The wasm file names never change: pthread workers load them by name. The demo hashes the directory instead.
- LASzip stays at 3.5 or later (Apache-2.0). 3.4 is LGPL, which static linking into wasm does not satisfy.
- A change to the converter needs a test in `e2e/library` that compares points with the source, not only counts. After one that matters, run `scripts/billion` with `wasm32 --compare` (12 GB of disk, 5 minutes): it shows the 32-bit module reads files above 4 GB.
- Numbers in the READMEs come from a measurement, with machine, browser and number of runs. Remeasure after changing the converter.
- Test in real Chrome: browsers embedded in other applications often cannot start workers from workers.
- Anything new that ships (a library, a sample) goes into `THIRD_PARTY_NOTICES.md`.
- The aim is the highest performance a browser allows (`docs/performance.md`). No allocations per frame or per point, nothing heavy on the page's thread (`e2e/app` fails if a conversion blocks it); before and after are measured, and what does not help is taken out.
- `docs/assumptions.md` says what the reused parts take for granted and what proves it. A new reused part gets its rows; a row without a proof is a risk to name.

No secrets.
