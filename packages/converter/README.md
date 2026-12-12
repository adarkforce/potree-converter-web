# potree-converter-web

Convert LAS and LAZ files to [Potree](https://github.com/potree/potree) 2 octrees in the browser: [PotreeConverter](https://github.com/potree/PotreeConverter) 2 compiled to WebAssembly, with threads. Nothing is uploaded. The octree is written to the browser's private storage (OPFS) as it is built, so a billion points convert in under 3 GB of memory.

[Demo](https://adarkforce.github.io/potree-converter-web/) · [Source](https://github.com/adarkforce/potree-converter-web) · [Benchmarks](https://github.com/adarkforce/potree-converter-web/blob/main/docs/benchmarks.md)

```bash
npm install potree-converter-web
```

## Quick start

After the three [set-up](#set-up) steps:

```js
import { PotreeConverter, OctreeRequestManager } from "potree-converter-web";
import { Potree } from "potree-core";

const converter = new PotreeConverter({ wasmUrl: "/wasm/" });
const support = await converter.checkSupport();
if (!support.ok) throw new Error(support.reason); // a sentence for the person

const octree = await converter.convert(file, { onProgress: ({ progress }) => (bar.value = progress) });

// Show it with potree-core and three.js:
const cloud = await new Potree().loadPointCloud("metadata.json", new OctreeRequestManager(octree.id));
scene.add(cloud);
```

## Set-up

**1. Headers.** The converter always uses threads (there is no single-threaded build), so the page needs `https` or `localhost` and:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Without control of headers (GitHub Pages), use [coi-serviceworker](https://github.com/gzuidhof/coi-serviceworker). With a Content Security Policy, allow `script-src 'self' 'wasm-unsafe-eval'` and `worker-src 'self'`.

**2. The `wasm` folder.** Copy `node_modules/potree-converter-web/wasm` to a directory of your site, same origin, and pass its address as `wasmUrl`. Keep the file names: threads load them by name. For long caching, version the directory name. With Vite or Next.js:

```json
"scripts": {
  "copy-wasm": "node -e \"require('fs').cpSync('node_modules/potree-converter-web/wasm', 'public/wasm', { recursive: true })\"",
  "predev": "npm run copy-wasm",
  "prebuild": "npm run copy-wasm"
}
```

**3. The bundler** must find the package's worker. Each row converted a file in Chrome on 6 December 2026:

| Bundler | What to do |
| --- | --- |
| Vite 8.4, Next.js 16.5 | Nothing. |
| webpack 5.113 | Nothing in a build. Dev server not tried. |
| Vite 7.3 | In development, `optimizeDeps: { exclude: ["potree-converter-web"] }`. |
| esbuild 0.28 | Bundle `potree-converter-web/worker` as its own ES module file; pass its address as `workerUrl`. |
| None | Skip steps 2 and 3; import `dist/index.js` where the package is served. |

## API

`new PotreeConverter({ wasmUrl, workerUrl, onLog })`, all optional. `onLog` gets the converter's log line by line.

`checkSupport()` resolves to `{ ok: true }` or `{ ok: false, code, reason }`.

`convert(file, options)` takes a `File` or `Blob`, runs after the converter's previous conversions, and resolves to the stored octree (`id`, `points`, `sourcePoints`, `files`, ...) plus `cached`.

| Option | Type | Default | |
| --- | --- | --- | --- |
| `onProgress` | `({ phase, progress }) => void` | | `phase`: `counting`, `distributing`, `indexing`, `saving`; `progress`: 0 to 1, overall. |
| `signal` | `AbortSignal` | | Stops at once and deletes what was written. |
| `name` | `string` | File's name, or `"cloud"` | Written to `metadata.json`. |
| `wasm` | `"wasm32" \| "wasm64"` | `wasm32`; `wasm64` above 100M points where available | WebAssembly module. |
| `memoryLimitMB` | `number` | 1/8 of reported memory, max 2048; else 512 | Memory for sorting points, all threads; above 0, rounded up to whole MB. The whole conversion takes about 500 MB more. |
| `outOfCore` | `boolean` | `false` | Stream to storage even for a small cloud: less memory, more time. |
| `encoding` | `"brotli" \| "meshopt" \| "none"` | `"brotli"` | Potree and potree-core do not read [`meshopt`](#meshopt). |
| `coordinateStep` | `number` | `0` (file's grid) | Round coordinates to this step, in the file's unit. A coarser file grid stays. |

**Cache.** A file converted before on the device returns at once with `cached: true`, recognised by content (above 64 MiB: size and 18 samples), unless another converter version made it. Each `encoding` and `coordinateStep` has its own octree.

## Errors

Branch on `code`; `message` (or `reason`) is an English sentence for the person and may change. Types: `ConverterErrorCode` (all), `SupportCode`, `UnsupportedFileCode`.

| Class | Codes |
| --- | --- |
| `ConverterError`, or `checkSupport()` | `insecure-context`, `not-cross-origin-isolated`, `no-file-storage`, `file-storage-blocked` (some private windows), `wasm-not-found`, `no-nested-workers` |
| `UnsupportedFileError` (a `ConverterError`; retrying cannot help) | `not-las` (empty file, web page), `las-version`, `point-format`, `too-many-points`, `no-points`, `incomplete-file`, `damaged-file`, `file-unreadable` (changed since chosen), `file-rejected` |
| `ConverterError` | `not-enough-storage`, `no-wasm64`, `did-not-start`, `worker-not-loaded` (see `workerUrl`), `converter-crashed` (often too little memory), `conversion-failed` |
| `InvalidOptionError` (a `RangeError`, with `option`) | `invalid-option`, before anything starts |

After `signal` aborts, `convert` rejects with the signal's reason.

## Showing the octree

`OctreeRequestManager` lets [potree-core](https://github.com/tentone/potree-core) read a stored octree node by node, as in the quick start. In the render loop: `potree.updatePointClouds([cloud], camera, renderer)`.

potree-core 2.0.17 shows Potree 2 clouds only in RGB, so a scan without colours is black. The fix (`688fdb8`) was unreleased when this was written; the demo uses a build of it.

### meshopt

`encoding: "meshopt"` compresses each node with [meshoptimizer](https://github.com/zeux/meshoptimizer)'s vertex codec, version 1, for your own viewer: decode with `MeshoptDecoder.decodeVertexBuffer(points, node.numPoints, size, bytes)`, where `size` is the sum of the attribute sizes rounded up to a multiple of 4 (padded with zeros). `metadata.json` says `"encoding": "MESHOPT"`; everything else is plain Potree 2. Points are in Morton order; a point takes up to 256 bytes.

Size, on 95 million points: 11.7 bytes a point against 9.3 for `brotli` (37.0 for `none`). Reading with the demo's code, one thread, on 2.4 million points: 29 million points a second against 8 million (46 million for `none`).

## Stored octrees

```js
import { listOctrees, madeByThisConverter, deleteOctree, openOctreeFile, exportOctree, requestPersistentStorage } from "potree-converter-web";

const octrees = await listOctrees();                               // newest first
madeByThisConverter(octrees[0]);                                   // false if another version made it
const file = await openOctreeFile(octrees[0].id, "metadata.json"); // a File, read lazily
await exportOctree(octrees[0], await showDirectoryPicker());       // also takes { signal, onProgress }
await deleteOctree(octrees[0].id);
await requestPersistentStorage();                                  // ask the browser not to evict them
```

An export (unless `meshopt`) is a plain Potree 2 octree that Potree 1.8.2 and potree-core open from any server answering Range requests.

## Limits

- LAS 1.0 to 1.4, point formats 0 to 8, plain or LAZ. No waveforms. Formats 4 and 5 tested only as plain LAS.
- One file, one octree, up to 4,294,967,295 points.
- A damaged LAZ file can convert with wrong values and no error: LAZ has no checksums.
- 64-bit integer extra attributes become doubles, exact up to 2^53.
- Beyond 10,000 points at exactly one position, the copies are dropped and counted. A coarse `coordinateStep` can cause this. Clouds whose axes have very different steps (metres on one axis, millimetres on another) can also lose distinct points within about 2 steps of the coarsest axis, beyond 10,000 in one place.
- Spans over 2^31 steps of the file's grid get a coarser grid.
- All formats get LAS 1.4's `classification flags` byte; formats 0 to 5 have no overlap bit or scanner channel (0): overlap is their class 12.
- Storage: about 2 times a LAZ file, or 0.4 times plain LAS (1.4 times with `encoding: "none"`); random attribute values take more. Check first:

```js
const needed = storageNeeded(await readLasHeader(file), file.size, "brotli");
storageShortage(needed, await navigator.storage.estimate()); // null, or { neededBytes, freeBytes }
```

`parseLasHeader(bytes, fileSize)` reads the first 375 bytes of a download that has just begun (`fileSize` may be `Infinity`).

## Versions and licence

Before 1.0 a minor version may change the API ([changelog](https://github.com/adarkforce/potree-converter-web/blob/main/CHANGELOG.md)). `potree-converter-web/internal/*` is not public API.

BSD 2-Clause. The wasm modules include PotreeConverter, LASzip 3.5 (Apache 2.0) and others: `THIRD_PARTY_NOTICES.md`.
