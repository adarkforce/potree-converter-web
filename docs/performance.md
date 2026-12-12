# Performance

The aim is the highest performance a browser allows. The rules:

- Nothing is allocated in a frame, or per node, point or request in a hot loop. Limit: 60 KB a frame with 1,500 nodes on screen.
- Points are decoded in WebAssembly, in workers. The page's thread does only input, the camera and GPU commands.
- Points are drawn by compute shaders, culled on the GPU, and nothing is drawn while nothing changes.
- Only the bytes in use are downloaded, the most urgent first, over six host names.
- Every change is measured before and after (machine, browser, runs). What does not help comes out.

Numbers: Chrome 158, Apple M2 Pro with 32 GB, canvas 3200 × 1900, the Netherlands around Amsterdam, unless said otherwise; variants ran in turns. The frame, culling and GPU-pass numbers were taken with the archive copied to the same computer, so the line does not count, and the shortest time of each counts; the network numbers below were taken over the real line from S3. Review this list at each release.

## Memory

- Vectors, arrays, closures, string keys, `Set`s and spreads in hot code are made once and reused. With 49,975,289 points: 51 KB a frame (2,340 before), page work 1.8 ms median (6.9 before).
- Point and node data live in typed arrays, one per field. Nodes have a number that indexes tables; no `Map`s.
- The page keeps no copy of what is on the GPU.
- Numbers are as small as they can be: grid steps, 16 bits, bit fields, half floats.
- Views of WebAssembly memory are remade only after it grows. Caches have byte limits.

## WebAssembly

- Point work runs in WebAssembly, a block of points per call.
- Fixed-width SIMD; hand-written where measured to help. Relaxed SIMD only for a measured gain: it needs Safari 27.3 and a second build.
- `-O3`, LTO, one codegen unit, no unwinding panics, `wasm-opt -O3`: each where measured to help.
- 32-bit memory where 4 GB is enough: with 64 bits every access is checked, 10% to 100% slower (SpiderMonkey).
- `instantiateStreaming` from an unchanging address, so the browser keeps the compiled code.
- Layers nobody looks at are not decoded.

## Threads

- Workers are made ahead and kept, never more than the cores the page and browser leave free.
- `SharedArrayBuffer` and `Atomics` only for cancel, progress and ring positions. Otherwise `ArrayBuffer`s are transferred, never copied.
- Work that can be given up is cut in pieces of a few milliseconds.

## GPU

- An atomic runs only after a plain read says it would change something: 34% faster on an RTX 3090 (Schütz 2021). `subgroupMin` first where many points share a pixel.
- One pass with `atomic-vec2u-min-max` where the GPU has it, two otherwise.
- Pages of 1,024 points outside the picture, or below a pixel, are culled on the GPU before their points are read: 3 to 5 times faster (Schütz 2022). Points are in Morton order, so pages are small boxes. Choosing nodes stays on the processor: it also decides downloads.
- Pipelines, bind groups and buffers are made ahead, never in a frame.
- At rest nothing is submitted: anything new that changes the picture must tell the renderer. While nodes arrive, the GPU works at most a third of the time. At most two frames in flight.
- Pass times come from `timestamp-query` (`?timing`). On the M2 Pro passes overlap and the clock follows the load: measure frame cost on a slow GPU.
- Picking is done on the GPU, which has the points.

A whole picture, all passes:

| Height | Points | Two passes | One pass | One pass, Morton |
| --- | ---: | ---: | ---: | ---: |
| 1,200 m | 50 million | 12.8 ms | 8.9 ms | 8.2 ms |
| 15 m | 2.1 million | 9.5 ms | 5.2 ms | 5.0 ms |

Culling by pages: 8.15 → 7.22 ms at 1,200 m. At 60 m, 8% of the points are in the picture; whole-node culling draws 19%, pages in Morton order 14%.

## Formats of points

Choice: the disk copy, read only by this viewer, is decoded 16-byte records in meshopt v1, level 1, Morton order. COPC and exported octrees keep their format unless `encoding: "meshopt"` is asked for.

Why: as small as LAZ, decoded some fifty times as fast. 25 nodes of Amsterdam (2,044,365 points), one thread:

| | Bytes a point | Decoded, points/s | Encoded, points/s |
| --- | ---: | ---: | ---: |
| LAZ, layers in use | 7.69 | 2.9 million | |
| meshopt, file order | 9.33 | 142 million | 20 million |
| **meshopt, Morton order** | **8.13** | **157 million** | **22.5 million** |
| Brotli 2, Morton order | 12.03 | 12.9 million | 7.6 million |

A second visit to 50 million points: 3.2 s from meshopt records, 10.9 s from LAZ.

- A grid coarser than the file's saves 16% to 25% more but moves points: whoever converts chooses it (`coordinateStep`); the country viewer never does.
- Whole scan points (31 to 37 bytes) are larger in meshopt than in Brotli (11.7 to 9.3 bytes, Midtown Manhattan). The converter defaults to Brotli because Potree does not read meshopt ([decision 0002](decisions/0002-one-kernel-culling-and-meshopt.md)).

## Network

- `Range` requests, 32 at once over six host names: HTTP/1.1 opens six connections per name.
- The most urgent first; what nobody waits for is cancelled. Adjacent parts are one request.
- `preconnect` to the hosts. Downloads stay on the disk.
- Large COPC nodes are read in 256 KB pieces side by side (`PIECE_BYTES`, `readPart.ts`): S3 sends each connection a few hundred KB/s. After 4 s, 1.59 M points drawn instead of 0.34 M (medians of 9 runs).
- A country's first index page is not read ahead of the viewer: no first picture sooner (Fast 4G, 4.37 s against 4.38).
- One worker starts while a country's list comes, not all: all made the first picture 0.6 s later (Denmark, Fast 4G).

Why six names: a cold flight to Rotterdam, 302 MB. Seconds until 90% and 98% of pixels are final:

| | 90% | 98% | MB/s |
| --- | ---: | ---: | ---: |
| 4 names, 32 at once | 10.2, 10.6 | 14.9, 15.0 | 19 |
| **6 names, 32 at once** | **7.8, 8.1** | **12.1, 12.2** | **23** |
| 6 names, 48 at once | 8.0, 8.3 | 11.5, 12.3 | 23 |

The extra names are S3's older dash form (`s3-eu-central-1`), same CORS.

## Storage

OPFS synchronous handles in workers: 385 MB/s written, 2,960 MB/s read. Large reads in order; writes gathered into blocks.

## Points worth their download

Choice: a node is drawn while its points are at least 0.6 pixels apart on screen, by the spacing measured in the node above, halved.

Why: the octree's own spacing is 0.55 to 1.7 times off in a country, 2 to 5 times in a file converted here. At 0.6 the eye cannot tell the pictures apart, with 27% fewer points and bytes. SSIM against the densest picture; two pictures of equal density score 0.964 (Rotterdam) and 0.992 (Amsterdam):

| Least distance | Rotterdam | SSIM | Amsterdam | SSIM |
| --- | ---: | ---: | ---: | ---: |
| Densest | 50.0 M | 1 | 49.9 M | 1 |
| **0.6** | **36.2 M** | **0.953** | **36.4 M** | **0.961** |
| 1 | 17.2 M | 0.820 | 17.1 M | 0.815 |

Scans from the ground are not measured ([assumptions.md](assumptions.md)).

## Moving

Choice: while the camera moves, nodes load for where it will be when they arrive, and draw for where it is. The next place is a rigid motion from the last 0.1 s of velocity, fading in 0.5 s. A flight's end loads first.

Why: a walk with held keys, line of 3 MB/s and 60 ms, three runs. Seconds until 90% and 98% of the pixels are final, summed:

| Nodes loaded for | 90% | 98% | Asked again |
| --- | --- | --- | --- |
| The camera of now | 14.2 to 14.4 | 21.4 to 24.2 | 311 to 364 |
| The camera when they arrive | 11.8 to 11.9 | 21.1 to 22.7 | 422 to 472 |

A second series on a more uneven line found no difference over the whole walk; the steady gain is moving forward (90% after 2.3 to 2.7 s instead of 3.5 to 4.1).

- Memory is a segmented LRU: nodes drawn at rest go after every node drawn on the way. Coming back costs 0.1 to 0.3 s.
- A request is given up 700 ms after it left the view. Never giving up halved re-requests (137 to 182) but delayed the last 2% (22.8 to 25.1 s).
- Not measured yet: requests others wait for are given up sooner, but only 250 ms after leaving the view.

## Tried and rejected

| Idea | Result | Why not |
| --- | --- | --- |
| Buffer pools; memory shared by decoder and page | About 1% of the time | Not worth it |
| LTO, another allocator, in the converter | No visible gain | |
| One queue for all workers | Helps only when the line beats the decoder | Real lines do not |
| Joining COPC parts that almost touch | 25% to 30% more bytes | Unneeded layers between |
| Hiding nodes behind others | Close by, culling leaves little; from the air nothing is hidden | |
| Choosing nodes by their points' box | 5% to 20% fewer points | Can drop a mast silently |
| Loading WebGL only when needed | | Overlay marks use it |
| Fewer COPC nodes at once, coarse first | 8 to 12 MB in the first 2 s, not 20 to 26 | Slower |
| 4 requests at once, not 32 | Faster on a 0.25 MB/s line | Measured only there |
| A request count adapting like TCP | Lost that gain; real line slower | Retry: shrink only on given-up requests |

Rejected web APIs: [web-apis.md](web-apis.md).

## Not possible (December 2026)

Not in the specification: WebGPU from several threads on one device, bindless buffers, 64-bit additions, texture atomics. Not available: a response read into shared memory, `DecompressionStream` with Brotli or zstd in Chrome, `mapSync`, `memory.discard`, compilation hints.

## Next

A test for the 60 KB a frame; separate pipelines for discs, which close by take most GPU time; 10-bit positions for small pages.
