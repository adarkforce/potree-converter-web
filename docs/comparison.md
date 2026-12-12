# The viewer against the others: rows and method

Results: [benchmarks.md](benchmarks.md#against-potree-itowns-and-giro3d). Here: every row, the method, and how to rerun. Raw rows in [`docs/comparison/`](comparison/), the scripts in [`scripts/compare-viewers/`](../scripts/compare-viewers/).

## Midtown: 95.5 million points, 518 MB of LAZ

| Viewer | First picture | Full detail | Points at rest | MB per million points | Peak MB (above empty page) | Data read |
| --- | --- | --- | --- | --- | --- | --- |
| this one, WebGPU | 0.18 s | 1.09 s | 9.69 M | 93 | 1,522 (903) | 282 MB |
| this one, WebGL | 0.16 s | 3.62 s | 10.00 M | 196 | 2,574 (1,958) | 267 MB |
| Potree 1.8.2, our octree, budget 1 M | 0.52 s | 1.14 s | 0.98 M | 726 | 1,332 (714) | 25 MB |
| Potree 1.8.2, our octree, budget 10 M | 0.44 s | 1.38 s | 1.29 M | 1,907 | 3,069 (2,452) | 130 MB |
| Potree 1.8.2, its COPC page | 0.45 s | 1.08 s | 1.99 M | 371 | 1,354 (737) | 37 MB |
| iTowns, hosted page | 1.70 s | 2.53 s | 1.20 M | 393 | 1,089 (470) | 31 MB |
| Giro3D 2.0.9, hosted page | 12.2 s | 12.4 s | 0.49 M | 1,828 | 1,509 (893) | 23 MB |

## One Dutch file: `C_01CZ2.copc.laz`, 352 million points, 2.15 GB on AWS

| Viewer | First picture | Full detail | Points at rest | MB per million points | Peak MB (above empty page) | Data read |
| --- | --- | --- | --- | --- | --- | --- |
| this one, `?country=netherlands` | 0.87 s | 21.4 s | 12.66 M | 104 | 1,936 (1,320) | 261 MB |
| Potree 1.8.2, its COPC page, budget 2 M | 0.83 s | 6.9 s | 1.97 M | 407 | 1,421 (803) | 64 MB |
| Giro3D 2.0.9, hosted page | 15.0 s | 18.6 s | 0.62 M | 1,107 | 1,308 (692) | 23 MB |
| iTowns, hosted page | does not open it: the file has no WKT record, which it requires | | | | | |

Medians of 5 runs. Runs differed most for Giro3D's first picture on Midtown (2.6 to 14.3 s) and for full detail on the Dutch file (6.1 to 83.2 s for this viewer, 4.1 to 20.6 s for Potree).
This viewer opened the whole country and was flown to the centre of that file from 4.5 km, so its neighbours are in the picture too; the others frame the file alone.
iTowns and Giro3D download their code over the internet, the others are served from this machine: compare first pictures only between viewers served from the same place.
Every viewer held 16.7 ms frames at the median and 16.7 to 16.8 ms at p95 and p99. Giro3D had one long frame in each Midtown run; no other viewer had more than two in five runs.

Converting Midtown, this converter used 150 to 155 s of CPU on 12 cores; PDAL, 7.4 GB of memory. PotreeConverter 2.1.5 does not build on macOS (upstream issues #664 and #686), so Potree 1.8.2 reads our octree.

## Method

- **Machine.** Apple M2 Pro (12 cores), 32 GB, macOS 26, Chrome 158.0.8127.108, headless with `--use-angle=metal --enable-unsafe-webgpu`, 1600 × 950 at 2× pixel density. 6 and 7 December 2026.
- **Runs.** `run.sh` starts a run only with nothing in `ollama ps`, 40% of memory free, no process above 150% CPU and a 1-minute load under 8. Each row records its load (4.1 to 10.4). The viewers take turns.
- **Pages.** Potree 1.8.2 is the release zip, plus a copy of `examples/viewer.html` that takes `?cloud=` and `?budget=` (`prepare.sh`); its `examples/copc.html` as is. iTowns and Giro3D are their official hosted COPC examples. Midtown is served from this machine with Range requests; the Dutch file comes from AWS.
- **First picture**: from navigation to the first frame with points. **Full detail**: the last change in the points drawn, once nothing changed and nothing was requested for 5 s.
- **Points**: for WebGL viewers, the largest count drawn into one framebuffer in a frame, from `POINTS` draw calls; for this one on WebGPU, from the nodes it chose to draw. Giro3D's own counter matched this count exactly on its own sample and on the Dutch file.
- **Memory**: resident memory of all of Chrome's processes, from `ps` every 250 ms, minus the same Chrome with a blank page (about 617 MB). Shared pages count more than once, alike for every viewer.

```bash
scripts/compare-viewers/prepare.sh /path/to/midtown-1.laz
node scripts/compare-viewers/serve.mjs 4400 compare-work/data
node scripts/compare-viewers/serve.mjs 4401 compare-work/rivals/potree
npm run build && (cd app && npx vite preview --port 4300 --strictPort)
scripts/compare-viewers/run.sh midtown ours potree18 itowns ours-webgl giro3d potree18-10M potree18-copc
scripts/compare-viewers/run.sh nl ours-country potree18-copc giro3d
scripts/compare-viewers/conversions.sh /path/to/midtown-1.laz
node scripts/compare-viewers/summarize.mjs compare.jsonl
```

The servers and the preview each need a terminal. The tables come from `runs-2026-12-07.jsonl`, the WebGL row from `webgl-doubling-2026-12-07.jsonl`, the conversions from `conversions-2026-12-07.txt`; the other two files are earlier series.

## Not measured

- Smoothness under strain: a throttled CPU, or a visible window above 60 frames a second.
- Potree on EPT. Cesium needs 3D Tiles, Cesium ion an account; deck.gl has no ready page; Potree-Next has no releases; `viewer.copc.io` is gone.
- Any other machine.
