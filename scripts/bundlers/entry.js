// What a site that uses the package would write. `check` converts a LAS or LAZ file and gives its number of points.
import { PotreeConverter } from "potree-converter-web";

const converter = new PotreeConverter({
  wasmUrl: "/wasm/",
  ...(globalThis.workerUrl ? { workerUrl: globalThis.workerUrl } : {}),
});

globalThis.check = async (bytes) => {
  const support = await converter.checkSupport();
  if (!support.ok) throw new Error(support.reason);
  const octree = await converter.convert(
    new File([new Uint8Array(bytes)], "check.laz"),
  );
  return octree.points;
};
