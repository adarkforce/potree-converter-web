import * as library from "/packages/converter/dist/index.js";
import {
  lasFromPoints,
  lasGrid,
  lasRows,
  makeLas,
  withExtraBytes,
  withWaveforms,
} from "./las.js";
import {
  octreeRows,
  octreeSpacing,
  octreeSums,
  octreeValues,
} from "./octree.js";

const log = [];
const converter = new library.PotreeConverter({
  onLog: (line) => log.push(line),
});

async function fetchFile(url, name = url.split("/").pop()) {
  return new File([await (await fetch(url)).arrayBuffer()], name);
}

/** Runs a conversion and reports either its result or its error, as plain data. */
async function convert(file, options) {
  const started = performance.now();
  try {
    return {
      ...(await converter.convert(file, options)),
      ms: performance.now() - started,
    };
  } catch (error) {
    return {
      error: String(error?.message ?? error),
      name: error?.name,
      code: error?.code,
      ms: performance.now() - started,
    };
  }
}

/** Converts `file` and compares every attribute of every point with `source` (an uncompressed LAS buffer). */
async function convertAndCompare(file, source, options) {
  const result = await convert(file, options);
  if (result.error) return result;
  const expected = lasRows(source);
  const actual = await octreeRows(result.id, lasGrid(source));
  const at = expected.findIndex((row, i) => row !== actual[i]);
  return {
    ...result,
    identical: at === -1 && expected.length === actual.length,
    expected: expected.length,
    actual: actual.length,
    firstDifference: at === -1 ? null : [expected[at], actual[at]],
  };
}

async function pathsUnder(directory, prefix = "") {
  const names = [];
  try {
    for await (const [name, handle] of directory.entries()) {
      names.push(prefix + name);
      if (handle.kind === "directory")
        names.push(...(await pathsUnder(handle, `${prefix}${name}/`)));
    }
  } catch (error) {
    // Deleted while it is walked, as after an abort: Firefox says so, the others give what was there.
    if (error.name !== "NotFoundError") throw error;
  }
  return names.sort();
}

Object.assign(window, {
  harness: {
    library,
    converter,
    log,
    convert,
    convertAndCompare,
    fetchFile,
    lasFromPoints,
    lasRows,
    makeLas,
    octreeSpacing,
    octreeSums,
    octreeValues,
    withExtraBytes,
    withWaveforms,
    storedPaths: async () => pathsUnder(await navigator.storage.getDirectory()),
  },
});
document.documentElement.dataset.ready = "true";
