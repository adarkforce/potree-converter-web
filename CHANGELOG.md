# Changelog

The package `potree-converter-web` follows [semantic versioning](https://semver.org). Until 1.0, a minor version may change the API.

## 0.1.0 (not yet released)

The first public version.

- PotreeConverter 2 in the browser: LAS 1.0 to 1.4, point formats 0 to 8, plain or LAZ, up to 4,294,967,295 points in one file, written to the origin private file system as it is built.
- 32-bit and 64-bit WebAssembly builds, chosen by the size of the cloud.
- Octree encodings: `brotli` (read by Potree and potree-core), `meshopt` and `none`.
- Stored octrees: list, open, export to a folder, delete; a file converted before is recognised by its content.
- `OctreeRequestManager`, to show a stored octree with potree-core.
- `checkSupport()`, and errors written for the person who chose the file, each with a stable `code` to branch on or translate.
- `convert` takes a `File` or a `Blob`, with an optional `name`.

Changed before the release, for anyone who used the repository:

- Errors carry a `code`: `ConverterError` (new), `UnsupportedFileError` and `InvalidOptionError` (new), with the types `ConverterErrorCode`, `UnsupportedFileCode` and `SupportCode`. Failures that were a plain `Error` are a `ConverterError`. `checkSupport()` answers `{ ok: false, code, reason }`.
- `NotLasFileError` is gone: test `error.code === "not-las"`.
- An option of `convert` that is not valid rejects at once with `InvalidOptionError`, a `RangeError` (an unknown `encoding` was a `TypeError`). `memoryLimitMB` of 0 or less was ignored or raised to 1, and is now refused; so are a `wasm`, `outOfCore` or `name` of the wrong kind.
- The option `build` is now `wasm`, and its type `ConverterBuild` is now `WasmTarget`.
- `isCurrent` is now `madeByThisConverter`.
- `storageShortage` answers `{ neededBytes, freeBytes }` instead of a sentence.
