# Mutants that survive

Written from the report of `npm run test:mutation` on 12 December 2026: 258 mutants that no unit test notices. The review gives each file one kind for its survivors, with exceptions for some lines (or for one mutator on a line), and a reason for each kind; it is not a verdict on each mutant one by one. Kinds: **equivalent** (no behaviour differs), **message or data** (only the text of a message, or a value in a table of data), **browser only** (reached only with a worker, WebGPU, the DOM or private fields, which the e2e tests cover), **accepted** (behaviour differs, but only on a tie of equal numbers, in timing, in memory, or on an edge kept untested on purpose).

In all: 99 equivalent, 32 message or data, 24 browser only, 103 accepted.

A change that makes a new mutant survive needs a test, or a line in the review of `scripts/mutation-survivors.mjs`, which writes this file.

| File | Survive | Equivalent | Message or data | Browser only | Accepted |
| --- | ---: | ---: | ---: | ---: | ---: |
| `app/src/country/countryFiles.ts` | 12 | 1 | 1 |  | 10 |
| `app/src/country/countryList.ts` | 1 | 1 |  |  |  |
| `app/src/country/countryOctree.ts` | 3 | 3 |  |  |  |
| `app/src/country/fileTable.ts` | 1 | 1 |  |  |  |
| `app/src/country/nearby.ts` | 3 | 3 |  |  |  |
| `app/src/country/nodeCache.ts` | 4 | 2 |  |  | 2 |
| `app/src/net/readPart.ts` | 8 | 2 | 1 |  | 5 |
| `app/src/points/attributeLayout.ts` | 1 | 1 |  |  |  |
| `app/src/points/decoder.ts` | 6 | 1 |  |  | 5 |
| `app/src/points/frame.ts` | 2 | 2 |  |  |  |
| `app/src/ui/format.ts` | 1 | 1 |  |  |  |
| `app/src/viewer/appearance/colours.ts` | 22 |  | 22 |  |  |
| `app/src/viewer/appearance/pointDiscs.ts` | 1 | 1 |  |  |  |
| `app/src/viewer/appearance/surfaceDensity.ts` | 4 | 4 |  |  |  |
| `app/src/viewer/camera/cameraMotion.ts` | 4 |  |  |  | 4 |
| `app/src/viewer/camera/flight.ts` | 3 | 1 |  |  | 2 |
| `app/src/viewer/camera/framing.ts` | 9 | 6 |  |  | 3 |
| `app/src/viewer/camera/navigation.ts` | 17 | 5 |  | 12 |  |
| `app/src/viewer/camera/stillness.ts` | 3 |  |  |  | 3 |
| `app/src/viewer/cloudOverview.ts` | 7 | 3 |  |  | 4 |
| `app/src/viewer/gpu/drawnTable.ts` | 2 | 2 |  |  |  |
| `app/src/viewer/gpu/gpuDrawing.ts` | 17 | 12 |  |  | 5 |
| `app/src/viewer/gpu/gpuPace.ts` | 28 | 3 |  |  | 25 |
| `app/src/viewer/gpu/gpuPoints.ts` | 7 | 6 |  |  | 1 |
| `app/src/viewer/gpu/gpuRenderer.ts` | 2 |  |  | 2 |  |
| `app/src/viewer/nodes/decoderPool.ts` | 1 |  |  |  | 1 |
| `app/src/viewer/nodes/nodeChooser.ts` | 22 | 5 |  |  | 17 |
| `app/src/viewer/nodes/nodeGeometry.ts` | 1 | 1 |  |  |  |
| `app/src/viewer/nodes/nodeLoader.ts` | 9 | 3 |  |  | 6 |
| `app/src/viewer/nodes/nodeMemory.ts` | 3 | 2 |  |  | 1 |
| `app/src/viewer/octreeFiles.ts` | 2 | 1 | 1 |  |  |
| `app/src/viewer/picking/exactPoint.ts` | 1 | 1 |  |  |  |
| `app/src/viewer/picking/nearRay.ts` | 3 | 3 |  |  |  |
| `app/src/viewer/picking/pickPoint.ts` | 3 | 3 |  |  |  |
| `app/src/viewer/quality.ts` | 10 | 3 |  |  | 7 |
| `packages/converter/src/convertOptions.ts` | 6 | 1 | 5 |  |  |
| `packages/converter/src/converter.ts` | 2 |  |  | 2 |  |
| `packages/converter/src/errors.ts` | 9 | 9 |  |  |  |
| `packages/converter/src/las/lasHeader.ts` | 1 |  | 1 |  |  |
| `packages/converter/src/las/lazRecords.ts` | 4 | 3 | 1 |  |  |
| `packages/converter/src/storage/octreeCheck.ts` | 2 | 1 |  |  | 1 |
| `packages/converter/src/support.ts` | 1 |  |  | 1 |  |
| `packages/converter/src/worker/convert.ts` | 6 |  |  | 6 |  |
| `packages/converter/src/worker/converterModule.ts` | 1 |  |  | 1 |  |
| `packages/converter/src/worker/runConversion.ts` | 3 | 2 |  |  | 1 |

## Why, file by file

- `app/src/country/countryFiles.ts`:
  - equivalent (1): `undefined` in place of `null` for a file that failed, which is tested the same way.
  - message or data (1): the reason given when the cloud closes.
  - accepted (10): branches that no list of the Netherlands reaches (negative depth, missing index, cells above the files), the size of the index cache (memory only), and its boundary at 64 files.
- `app/src/country/countryList.ts`:
  - equivalent (1): a loop one step past the end of a typed array, which reads nothing.
- `app/src/country/countryOctree.ts`:
  - equivalent (3): cell 0 gives the root whichever of "1", "0" or "" its digits come from.
- `app/src/country/fileTable.ts`:
  - equivalent (1): a loop one step past the end of a typed array.
- `app/src/country/nearby.ts`:
  - equivalent (3): loops one step past the end of typed arrays, and removing duplicates from a list that has none.
- `app/src/country/nodeCache.ts`:
  - equivalent (2): the regex without `^` still matches from the start; a missing entry ends in the `catch` that also gives null.
  - accepted (2): which of two halves of equal size is dropped, and forgetting a deleted entry (memory only).
- `app/src/net/readPart.ts`:
  - equivalent (2): rotating a list by 0, and a shortcut for when no name is failing.
  - message or data (1): the reason given to a request that took too long.
  - accepted (5): boundaries on `performance.now()` and when an answer is noted (timing), and which of two errors an aborted read throws.
- `app/src/points/attributeLayout.ts`:
  - equivalent (1): an unknown attribute type is already kind 0, as "absent" is.
- `app/src/points/decoder.ts`:
  - equivalent (1): viewing the settings again each frame gives the same view.
  - accepted (5): freeing the wasm memory of a decoder: memory only.
- `app/src/points/frame.ts`:
  - equivalent (2): arrays that are filled by index before they are read.
- `app/src/ui/format.ts`:
  - equivalent (1): a minus sign can only be the first character, with or without `^`.
- `app/src/viewer/appearance/colours.ts`:
  - message or data (22): class names and colours of the palette: a test of each would copy the data.
- `app/src/viewer/appearance/pointDiscs.ts`:
  - equivalent (1): subtracting half always gives the same rest on that side.
- `app/src/viewer/appearance/surfaceDensity.ts`:
  - equivalent (4): loops one step past the end of typed arrays, or into bytes that a later copy overwrites.
- `app/src/viewer/camera/cameraMotion.ts`:
  - accepted (4): ties on equal numbers, and a threshold of 1e-6 that no camera reaches between frames.
- `app/src/viewer/camera/flight.ts`:
  - equivalent (1): a `[0, 0]` that is never read on a straight flight.
  - accepted (2): ties on equal numbers.
- `app/src/viewer/camera/framing.ts`:
  - equivalent (6): points in a line, where the determinant's guard and 0/0 give the same flat result, and a sum that is centred anyway.
  - accepted (3): ties on equal numbers.
- `app/src/viewer/camera/navigation.ts`:
  - equivalent (5): the guards of a pick and of its timer back each other: either one alone stops a second answer.
  - browser only (12): the keys of the keyboard, read only by the `Navigation` class on a page.
- `app/src/viewer/camera/stillness.ts`:
  - accepted (3): an angle or a distance exactly at the limit, which a real camera does not produce.
- `app/src/viewer/cloudOverview.ts`:
  - equivalent (3): growing a scratch buffer that is large enough anyway, and a loop past the end of a typed array.
  - accepted (4): points exactly on a bound, and the bounds of the selection loop.
- `app/src/viewer/gpu/drawnTable.ts`:
  - equivalent (2): a first value that is replaced, and a ninth octant that does not exist.
- `app/src/viewer/gpu/gpuDrawing.ts`:
  - equivalent (12): first values that the first view replaces, a round that is only compared for equality, a sixteenth element that does not exist, and an `isShown` that is true or false for every node alike.
  - accepted (5): the first values of `isListed` and `isInOrder`, releasing dropped nodes (memory only), and the bytes of a sample, which in the unit tests has no points.
- `app/src/viewer/gpu/gpuPace.ts`:
  - equivalent (3): the insertion sort's bounds and its order among equal costs.
  - accepted (25): ties on equal numbers, bookkeeping that shows only when the picture at rest changes while the moving one does not, and one step of the insertion sort run the other way, which no test shows and is not proven equivalent.
- `app/src/viewer/gpu/gpuPoints.ts`:
  - equivalent (6): loops and guards one step past the end, where the next page is undefined.
  - accepted (1): the count of a run of pages when it starts at the first: untested edge.
- `app/src/viewer/gpu/gpuRenderer.ts`:
  - browser only (2): the size of the view's buffer, which only a WebGPU device reads.
- `app/src/viewer/nodes/decoderPool.ts`:
  - accepted (1): forgetting how to give up a decode that has ended: memory only, the next decode on that worker replaces it.
- `app/src/viewer/nodes/nodeChooser.ts`:
  - equivalent (5): a first value that is replaced, a seventh plane that does not exist, and a sign test of a factor that is then multiplied by 0.
  - accepted (17): the order of the heap among nodes of equal size, its bounds, the `used` count (memory only), and boxes exactly on a plane.
- `app/src/viewer/nodes/nodeGeometry.ts`:
  - equivalent (1): a loop one step past the end of a typed array.
- `app/src/viewer/nodes/nodeLoader.ts`:
  - equivalent (3): first values that are replaced, and an early return that would go on with no nodes.
  - accepted (6): releasing dropped nodes (memory only), a tie between two ways that left at once, and a guard that needs one node read twice.
- `app/src/viewer/nodes/nodeMemory.ts`:
  - equivalent (2): a first value that is replaced, and a round that is only compared for equality.
  - accepted (1): releasing dropped nodes: memory only.
- `app/src/viewer/octreeFiles.ts`:
  - equivalent (1): the body of a response that has one.
  - message or data (1): the text of an error message.
- `app/src/viewer/picking/exactPoint.ts`:
  - equivalent (1): one more point, which always lies outside the box.
- `app/src/viewer/picking/nearRay.ts`:
  - equivalent (3): a fourth axis that repeats the third, and a guard whose infinities give the same answer.
- `app/src/viewer/picking/pickPoint.ts`:
  - equivalent (3): a first value that is replaced, and two early skips that only save time.
- `app/src/viewer/quality.ts`:
  - equivalent (3): the factor of a full or a reduced resolution is 1 at a resolution of 1.
  - accepted (7): ties on equal numbers and on `now`, and a coarser step that a recent failure always blocks.
- `packages/converter/src/convertOptions.ts`:
  - equivalent (1): `Number.isFinite` already refuses what is not a number.
  - message or data (5): the text of an error message.
- `packages/converter/src/converter.ts`:
  - browser only (2): `onLog` is called only from the conversion worker.
- `packages/converter/src/errors.ts`:
  - equivalent (9): the `true` values of a table used only for its keys.
- `packages/converter/src/las/lasHeader.ts`:
  - message or data (1): the text of an error message.
- `packages/converter/src/las/lazRecords.ts`:
  - equivalent (3): an empty record at the very end is refused as no record; the user ID is always 14 characters and two NULs, so the regex variants match the same.
  - message or data (1): a record of exactly 34 bytes is refused with the other of two messages.
- `packages/converter/src/storage/octreeCheck.ts`:
  - equivalent (1): a loop back to the first chunk is found one step later, with the same reason.
  - accepted (1): only an input that the types forbid throws an error that is not about the octree.
- `packages/converter/src/support.ts`:
  - browser only (1): the probe's file name is fetched only by `checkSupport` in a browser.
- `packages/converter/src/worker/convert.ts`:
  - browser only (6): the OPFS mount, the encoding names and the read error are used only with the wasm module in a worker.
- `packages/converter/src/worker/converterModule.ts`:
  - browser only (1): whether the engine runs memory64 differs between Node 22 and 24, so no unit test can pin the probe.
- `packages/converter/src/worker/runConversion.ts`:
  - equivalent (2): the first mark never equals either empty value; a failed storage estimate gives the same mark as `undefined`.
  - accepted (1): measuring the storage at 2.0 s or 2.1 s: timing only.
