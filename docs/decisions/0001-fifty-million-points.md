# 0001 — Fifty million points at once, drawn by compute shaders

Date: 2026-12-04 · Status: accepted, changed by measurement (see the end)

WebGPU compute shaders draw up to 50 million points; WebGL stays as the fallback. A country's limit is the network, not the GPU.

## Context

Wanted: 50 M points on screen, also while moving, within fixed memory, requests and workers, without flicker. Measured 4 December 2026 (Chrome 158, Apple M2 Pro, 32 GB, 3200 × 1900):

- A country stopped at 4 M points (`enoughPoints`, 50 MB a view).
- WebGL's node texture is 2,048 texels wide: at most 2,000 nodes, about 6 M points, 21 ms a frame.
- Synthetic points, median of 9 frames: WebGL `POINTS` of 3 pixels, 50 M in 46 ms. WebGPU compute with `atomicMin`, 1 pixel, 50 M in 8.7 ms, 100 M in 15.3 ms; 3 × 3 splats, 50 M in 44 ms.
- laz-perf, as we called it, decodes 1.1 M points a second on one thread.
- The Netherlands' archive sent 3 to 16 MB/s: 50 M points (500 MB) take half a minute to three minutes.

## Decision

Two renderers behind one interface: WebGPU compute where there is an adapter, else WebGL as it was. `?renderer=webgl` forces the second.

1. **Points on the GPU**: fixed buffers split into pages of 1,024 points; a node takes any whole pages, so nothing fragments or moves. 12 bytes a point (x, y, z in 21 bits of the node's box, intensity, class, returns), 16 with RGB.
2. **Drawing**: a depth pass with `atomicMin`, a colour pass, then hole filling and eye-dome lighting. One pass where `atomic-vec2u-min-max` exists.
3. **Sizes**: each node's measured spacing is projected; above one pixel the shader finds the finest visible node there and draws a disc, without the 2,048 limit.
4. **Choosing nodes**: our own walk (`chooseNodes.ts`), a heap by on-screen spacing, within points and bytes. A drawn node's parent is always drawn.
5. **Loading**: the largest on screen first, 12 at a time; a request is dropped only after some time outside the view; hidden nodes last.
6. **Unloading**: least recently drawn first, children before parents, never what is drawn; in pages, down to 90% at once.
7. **How many points**: follows the GPU's time, up to 50 M on desktops with 16 GB or more, 20 M with 8 GB, 5 M on phones. Nothing is drawn at rest.
8. **The network**: points at rest are the person's choice, careful on phones and with `saveData`. Downloaded nodes are kept on disk.
9. **Decoding**: one Rust SIMD kernel for Potree and COPC, adopted per input only if measured faster.
10. **Failures**: a lost device or refused buffer halves everything.

Stages: A, renderer behind a flag; B, choosing and budget; C, default; D, kernel; E, disk cache and hidden nodes.

## Consequences

Two renderers to keep equal: every test runs with both.

## Alternatives

- **WebGL with two budgets**: works everywhere, but coarser at each move, and 2,000 nodes stay the limit.
- **three.js WebGPURenderer**: rasterizes points, which is slow; the gain is in compute.
- **Everything in a worker with OffscreenCanvas**: to be measured after stage B.

## Verification

50 M points from a local server: under 16.7 ms a frame while moving, memory under the limit after 10 minutes, no node asked for twice within 5 seconds, the same picture as WebGL within a tolerance, all tests with both renderers.

## Current state

Stages A to C are done; E without hidden nodes; D decodes COPC only. Amsterdam from 1,200 m: 49,968,853 points in 1,066 nodes, 17.5 ms a frame, where WebGL stops at 1.9 million. They took 193 s to arrive with 12 requests from 2 hosts, about 95 s with 32 from 4, all the line has.

Changes from the plan, each for a reason:

- Buffers of 128 MiB, smaller for small limits: every adapter can bind them.
- The cutoff is 0.6 pixels of spacing measured in the node above, for every cloud. The octree's own spacing was 0.55 to 1.7 times off in a country, 2 to 5 times in a converted file. Ground scans are not measured: a risk. See [performance](../performance.md).
- Requests are dropped after 700 ms outside the view.
- Nodes go to the Cache API, not OPFS: no index of our own. Between 250 MB and 4 GB per `storage.estimate()`, 1 GB where it does not tell.
- GPU time is when the submitted work ends: `timestamp-query` is not everywhere.
- `PointSpacing` stays on the page's thread for now.
- The point count does not swing: it falls fast and rises slowly, like Unreal's and HDRP's dynamic resolution. An average swung by 30% when one frame in twenty was slow. `quality.test.ts` holds WebGL's changes under 16 in 4 minutes.
- Nodes are loaded for where the camera will be when they arrive. Over a 3 MB/s line, moving forward, the picture is 90% there in 2.3 to 2.7 s instead of 3.5 to 4.1 (8 runs of 9); over a whole walk, 17% sooner in one series and no different in a second. See [performance](../performance.md).
- Bytes per point are measured per cloud, at least 20: 13 to 17 in a country, 23 to 29 in a converted file, 33 in the endless octree. A fixed 20 filled 90% of memory, and coming back reloaded.
