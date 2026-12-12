# scripts

Files stay where they are: other files read them by path. How to run each one is in its first lines.

- `bench/`: the page's thread and a walk with held keys over a country, timed in Chrome against a built demo.
- `billion/`: converts many copies of one LAZ file side by side in Chrome (`convert.mjs`), checks the octree against the source (`compare.cpp`), and compares point encodings (`encodings.mjs`).
- `bundlers/`: builds a small site with each bundler the package README names, from the packed package, and converts a file with each (`check.mjs`, before a release).
- `compare-viewers/`: gets rival viewers, runs each on the same datasets on a quiet machine, and writes the table of `docs/comparison.md`.
- `country/`: `country.py` writes a country's list of COPC files (`app/public/countries/`); `answer-times.mjs` fails when S3 answers late (before a release).
- `native/`: the converter built natively: the same points as in Chrome (`chrome.mjs`, `compare.mjs`, `several-files.mjs`), A/B timing (`ab.sh`) and profiles (`sample.sh`, `laz-bench`).
- `build-points.sh`: builds `native/points` into the demo's decoder, `app/src/points/points.wasm`, and writes `points.sources`.
- `build-potree-core.sh`, `potree-core-colours.patch`, `potree-core-depth.patch`: rebuild `app/vendor/potree-core` from upstream with these patches.
- `build-wasm.sh`: builds both converter modules into `packages/converter/wasm/` (Emscripten 7.0.0).
- `convertInChrome.mjs`: the steps the scripts share to convert a file in real Chrome through the harness page.
- `make-large-cloud.sh`: downloads the 95-million-point cloud of the README's table.
- `mark-converter.mjs`: writes which compiled modules the package has; `--check` only compares (run by `npm test`).
- `verify-wasm.sh`: builds the committed converter modules again and compares the bytes.
