# Changes to PotreeConverter

This is a copy of [PotreeConverter](https://github.com/potree/PotreeConverter) 2.1.2, with the corrections of upstream commit `db42c63` (2 November 2026) to the extra attributes, the Poisson sampling and the chunks of exactly 10,000 points, changed to run in a browser. The rest of versions 2.1.3 to 2.1.5 is not here. It is compiled with Emscripten, and natively for macOS and Linux (`native/native.cmake`), so that a server converts as the browser does. Windows is not built.

To convert billions of points in a browser, where memory and storage are scarce:

- The octree is compressed with Brotli, as `--encoding BROTLI` does upstream, at quality 2 instead of 6. The encoder is rewritten (`node_encoder.cpp`).
- `MESHOPT` is another encoding, which upstream does not have: the records of a node in Morton order, filled up to a multiple of 4 bytes, in meshoptimizer's vertex codec.
- `coordinateStep` gives the coordinates a coarser grid than the file's.
- The temporary chunks are compressed too, in blocks that can be decoded one by one (`PointBlocks.h`). Their sizes no longer tell how many points they hold, so `chunks/metadata.json` does.
- Cells of the counting grid are joined into chunks of at most 2 million points instead of 10, or fewer where the memory limit is low. A single cell can hold more, up to 10 million or to what fits in the limit. Above that it gets a finer grid, and the points are counted again (`ChunkGrid`): one stray point far away no longer puts the whole cloud into one chunk.
- The indexer's threads reserve memory before they read a chunk, and wait while too much is reserved (`MemoryReservation`).
- The Poisson sampler is rewritten. The rule is upstream's: from the centre outwards, a point is taken if it is far enough from those already taken. The neighbours are found in a grid, instead of going back through the points sorted by distance, which gave up after 10,000 of them and near the centre took points that were too close. A node that gives all of its points to its parent is no longer left in the hierarchy without data.
- The pass that counts the points decodes only their coordinates.
- The nodes above the chunks are sampled by all the threads, not by one.
- The threads that distribute the points sort them by chunk, and the thread that writes them starts with the file that has the most to write.
- The grid of counters becomes the lookup table in place. They were two grids.
- Coordinates use 31 bits before they get a coarser scale, not 30. The scale of each axis leaves room for the header's box on that axis: a point beyond it on a short axis whose index would not fit in 31 bits, or below 0, is reported as outside the box, instead of overflowing or moving.
- The counters of the nodes above the chunks are 64-bit.
- The number of points left out is counted, so that the caller can check that no other is missing.

To run in a browser:

- The conversion runs inside a long-lived module. Nothing ends the process: `exit` raises an exception, a failure in any thread stops the conversion, and its reason reaches the caller (`native/src/potree_runtime_config.cpp`).
- The temporary chunks and the octree are written to the browser's private file storage (OPFS) through WasmFS. Fewer, larger writes and a bounded amount of memory in flight suit it.
- `hierarchy.bin` is written in one pass.
- The thread that fills a buffer of the octree writes it, and nodes are copied into it under its lock.
- The input is read through a read-ahead buffer for each thread.
- Progress is reported as a number, and progress messages go through Emscripten's `out` and `err`, which do not take the C library's locks.
- LASzip 3.5.0 (Apache-2.0) replaces the bundled 3.4.1 (LGPL-2.1). The number of chunks and the sizes of the layers, which it reads from the file, are checked before they are used.

Corrections that are not specific to the browser:

- Compressed octrees hold the coordinates as they are. Version 2.1.2 moved every point of them by one step of the file's grid on each axis. Upstream corrected this later too.
- Coordinates are rounded to the file's grid instead of truncated, which moved points by up to one step.
- A header box that is tighter than the points by up to 1.5 steps of the file's grid no longer stops the conversion. The grid is numbered from below the box, by at least two of its steps and at least two steps of the coarsest file, so those points keep their coordinates.
- Errors of LASzip on open, seek and read are reported. A truncated LAZ file no longer gives an octree with made-up points.
- Failed writes (a full disk) are reported, and reads of temporary files that end too early.
- Extra attributes are read only from the `LASF_Spec` record that defines them. Names and descriptions are bounded and escaped in `metadata.json`.
- The scan angle of formats 0 to 5 is stored as a signed number: -18 degrees read as 238.
- Formats 6 to 8 keep return numbers above 7.
- Every format keeps all the flags, in the byte that LAS 1.4 gives them, as `classification flags`: synthetic, key-point, withheld and overlap in bits 0 to 3, the scanner channel in 4 and 5, the scan direction in 6, the edge of the flight line in 7. Upstream keeps the first four bits for formats 6 to 8 and none for 0 to 5, which lose synthetic, key-point and withheld from the classification. Formats 0 to 5 take one byte more per point. In them the overlap bit and the channel are always 0: those formats have no such fields, and mark overlap as class 12, which stays in the classification.
- Where many points are close together, boxes are split until all points of a box have the same position, or until level 30. Above 10,000 points in such a box, one point of each position is kept and then copies, up to 10,000; the rest are counted as left out. The records are taken in the order of their bytes, so the same points are kept whatever order the threads gave them. Where all axes have the same step, a box of level 30 spans at most two steps on each axis, and only copies are left out. Where one axis has a much coarser step than another (a scale coarsened past 2^31 steps on one axis, or a file with different steps per axis), the box spans many steps of the finer axes, and distinct positions beyond 10,000 are left out too. Version 2.1.2 dropped points that shared a position with another even if they differed in the rest, and some that did not. Upstream corrected part of this later.
- A box much larger than the cloud, and a cloud of a few points, no longer give an octree without a root.
- The extra bytes are read at the place their description gives, and only inside the record. Extra attributes with the name of a LAS attribute get the suffix "(extra)".
- Records with many extra bytes are read in smaller batches, and the counting pass no longer sets aside memory it did not use.
- Positions stay on the source's own grid of coordinates when the box in the header is not on it. They were off by up to half a step.
- Extra attributes of 64-bit integers are stored as doubles, exact up to 2^53: potree-core has no decoder for 64-bit integers, and drew nothing.
- A header box without a size is reported as such: it can also mean a header that was never filled in.
- Formats 4 and 5 no longer get waveform attributes, which were all zero and which potree-core cannot read.

For the native build:

- macOS reads the process's memory from Mach (`unsuck_platform_specific.cpp`), and seeks with `fseeko`. Upstream builds only on Windows and Linux.
- The command takes `--threads`, `--memory-limit` (MB) and `--coordinate-step`, which the browser's module takes in its request. With the same values the octree is the browser's.
- It reports a failure that a thread recorded, with exit code 1, and the number of points left out.
- Several files keep their coordinates where their grids nest: on each axis whose steps are whole multiples of the finest and whose offsets are whole steps apart, the octree's grid starts on theirs. Where they do not nest, for example feet and metres, a warning says that points can move by up to half a step.
