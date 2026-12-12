# 0002 — One kernel for the points, culling on the GPU, meshopt on the disk

Date: 2026-12-04 · Status: accepted

One Rust kernel decodes points for the GPU, which keeps and culls them. The cache holds meshopt; the converter writes Brotli.

## Context

After 0001 the page was in the way: per frame 6.9 ms of work and 2.3 MB allocated; 903 MB of memory; 10.9 s to decode again on a second visit ([performance](../performance.md)).

## Decision

1. A Rust SIMD kernel decodes Potree and COPC. The page keeps a sample per node; picking asks the GPU (`gpu/gpuPick.ts`).
2. Node choice stays on the processor, which needs it for downloads: under 2 ms for 1,500 nodes.
3. The GPU culls pages of 1,024 points (`gpu/gpuCull.ts`); Morton order keeps their boxes small.
4. A picture at rest is not drawn again.
5. The cache holds meshopt: as small as LAZ, read about fifty times as fast.
6. The converter defaults to Brotli: meshopt reads 3.6 times as fast but is 12% to 25% larger, and Potree and potree-core cannot read it.

## Consequences

What changes the picture must be noticed in `GpuPicture.draw`.

## Alternatives

Traversal on the GPU: under 2 ms saved, and downloads still need it.

## Verification

`npm test`, `fidelity.spec.ts`, `endless.spec.ts`.
