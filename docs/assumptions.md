# What this relies on

What the reused parts and our own code take for granted, and what proves it. A row marked **Risk** has no proof. Read it before replacing a part, and again at each release.

**Test**: a test fails when it stops holding. **Script**: run by hand before a release. **Once**: tried by hand once, on 4 December 2026 unless dated.

## Converter

| Assumption | Proved by | Risk if wrong |
| --- | --- | --- |
| Input is sound: whole, points inside the box, under 2^32 points, room to store | Test: `failures.spec.ts`, `lasHeader.test.ts` | None: a message |
| The file does not change while it is read | Test: `failures.spec.ts` | Firefox reads the changed file on |
| Temporary files are read back whole | `readExactly` in `unsuck.hpp`; no test | None: the conversion stops |
| A stored octree was made by this converter | Test: `storage`, `convert`, `link` specs; `npm test` checks the mark | Opened from the list, it keeps old defects |
| Tabs can convert at the same time | Test: `storage.spec.ts` | A lost or mixed octree |
| Coordinates fit in 31 bits | Package README only | Coarser grid above 2,147 km in mm |
| LAZ contents are right (no checksums) | Package README only | Wrong values |
| The 32-bit module reads LAZ above 4 GB | Script: `scripts/billion` with `wasm32 --compare` (5.7 GB) | Wrong points |
| The same for LAS above 4 GB | **Risk**: once, 2.5 and 4.75 GB | Wrong points |
| LAZ files have a chunk table | **Risk**: the writing program decides | Silently slower: 3.3 s instead of 1.8 for 6 M points |
| meshoptimizer's decoder reads our meshopt nodes | Test: `fidelity.spec.ts`, every attribute | Wrong points |
| Who opens a meshopt octree knows it is meshopt | Package README; Brotli is the default | No points, no useful error in Potree |
| Storage keeps what was written | **Risk**: only file sizes are compared | Damaged nodes |
| Withheld points (formats 0 to 5) may be shown | Package README | Deleted points shown |
| Firefox and Safari behave like Chrome | Test: all e2e in Firefox 159 and WebKit 27.2 (CI `engines`) | Gaps below |
| Real Safari works | Once, 6 Dec: Safari 26.5 on macOS and in the iOS Simulator | A broken page |
| A real iPhone works | **Risk**: untested | A broken page |

Gaps: no device memory in Firefox or Safari; Firefox saves an octree as three downloads; the Simulator's WebGPU has no GPU. Open: WebKit `country.spec.ts` with silent hosts; on GitHub's llvmpipe a quick pan slips by 1.86 (`slowPick.spec.ts`).

## Viewer

`gpu.spec.ts` skips on GitHub's machines, which have no GPU.

| Assumption | Proved by | Risk if wrong |
| --- | --- | --- |
| Every drawn node has its parent drawn | Test: `country.spec.ts` | Points of the wrong size |
| WebGL draws at most 2,048 nodes | `MOST_NODES` is 2,000 | No picture |
| Without `atomic-vec2u-min-max`, both passes agree on each distance | Test: `gpu.spec.ts` removes it. **Risk**: no GPU lacking it was tried | Holes |
| A culled page of 1,024 points has no visible point | Test: `gpu.spec.ts`, bit by bit against no culling | Holes at the edges |
| A page's box fits its current points | Only pictures in `view.spec.ts`, `endless.spec.ts` | Holes until rewritten |
| Nothing that changes the picture is missed at rest | Test: `view.spec.ts` | An old picture |
| Decoder, shaders and `pointSample.ts` agree on each bit | Test: `decoder.test.ts`, `endless.spec.ts` | Points in wrong places |
| 21 bits per node coordinate are enough to draw | Test: `decoder.test.ts` | Points move (below) |
| Potree metadata bounds hold all points | Test: `decoder.test.ts` | None: the node is decoded again in its own box |
| A measure uses the file's coordinates | Test: `view.spec.ts` (1 µm in a 60 km node), `exactPoint.test.ts` | Distances off by cm |
| WebGPU picking widens node boxes enough (`nearRay.ts`) | Test: `picking.test.ts`; `view.spec.ts` against WebGL | A drawn point is missed |
| GPU and processor pick the same point | Test: `view.spec.ts` | Wrong distances |
| A GPU out of memory says so | Test with a removed GPU (`recovery.spec.ts`). **Risk**: never a full one | A wrong picture |
| WebGPU draws on a real GPU | Software adapters are refused | Minutes per picture |
| Each level is twice as dense as its parent | **Does not hold**: `PointSpacing` measures each node; `view.spec.ts` | Wrong sizes and node choice |
| Points closer than 0.6 px add nothing visible | Pictures, [performance](performance.md). **Risk**: dense ground scans | Lost detail |
| Where the camera stood beats what it passed | Test: `nodeMemory.test.ts`, `endless.spec.ts` | Paths flown back and forth reload |
| A movement goes on briefly, fading in about 0.5 s | Test: `cameraMotion.test.ts` | Nodes asked for where the camera does not go |
| A point takes at least 20 bytes | Measured per cloud past 200,000 points. Test: `endless.spec.ts` | Coming back reloads |
| Colour depth is per cloud, not per value | `potree-core-colours.patch`. Test: `view.spec.ts` | Dark colours shown bright |
| 32-bit positions are enough | Test: `endless.spec.ts`, 1,049 km wide | Points move |
| Heights have the unit of x and y | **Risk**: the label says "in the file's units" | Meaningless lengths |
| The page sends nothing elsewhere | **Risk**: its policy does not bind workers; only our code | Data leaves the page |

Precision: nodes up to 2 km keep the file's millimetres; larger ones step by size / 2,097,151 (±7.5 cm in the Netherlands' root, exact from level 8). On screen that is about 1/32,000 of a node's spacing.

## Country

| Assumption | Proved by | Risk if wrong |
| --- | --- | --- |
| Every point of the files is in one node | Test: `country.spec.ts` | Seams, or points twice |
| Format 6, 7 or 8; scale a whole part of a metre, offset whole metres | `country.py` refuses others; `country.spec.ts`. **Risk**: no format 8 file | Clouds misplaced |
| Each file's octree is a cube from its smallest point | `country.py`, every header | Nodes looked for in the wrong place |
| Few files' octrees exceed a cell of level `filesFrom` | `country.py` stops at 2% (Denmark: 378) | Their first nodes left out |
| All files share one coordinate system | **Risk**: no file says so; checked by hand below | Parts misplaced |
| A file is the one the list was made from | Test: `country.spec.ts` | Missing parts, also in neighbours' cells |
| One of six addresses answers | Test: `country.spec.ts` | None: the next is asked |
| S3 starts answering within 4 s | **Does not always hold.** Script: `scripts/country/answer-times.mjs` | A part downloaded twice |
| A node on disk is the one downloaded | **Risk**: only size and point count compared | Wrong values |
| A node's points can be in any order | Test: `decoder.test.ts` | None |
| A node decodes without its last layers | Test: `decoder.test.ts`, `copcExtra.test.ts`. Once: one file against PDAL | Wrong values |
| The overview's points are also in the files | **Risk**: the publisher decides. Once: 368 of 368 | Points found nowhere else |
| Nothing real is below -20 m | **Risk**: ten files reach -650 m | Those points left out |

Coordinates, checked 6 December 2026: Netherlands, AHN says national, sheets do not overlap; Denmark, the LAZ originals say ETRS89 / UTM 32N + DVR90; Switzerland, only LV95 fits, and the Matterhorn's square reaches 4,478.8 m, its LN02 height. S3 from Italy, same day: 1 answer of 400 after 4.4 s; on a busy line, 15 of 64.
