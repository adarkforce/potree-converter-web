// A COPC file whose points have extra bytes, five of them: each is a layer of its own after the nine of format 6.
// The worker asks for a node only up to the end of the intensities. This shows that what the decoder decodes from
// that part is what laz-perf decodes from all of the node, for every node of the file.
//
// e2e/fixtures/extra.copc.laz was written by PDAL 2.9.2 from the country's tile_1_0:
//   pdal translate e2e/fixtures/country/tile_1_0.copc.laz e2e/fixtures/extra.copc.laz ferry assign \
//     --filters.ferry.dimensions="=>Height,=>Flag" --filters.assign.value="Height = Z * 2.5" \
//     --filters.assign.value="Flag = Intensity / 300" --writers.copc.extra_dims="Height=float,Flag=uint8" \
//     --writers.copc.scale_x=0.001 --writers.copc.scale_y=0.001 --writers.copc.scale_z=0.001 \
//     --writers.copc.offset_x=0 --writers.copc.offset_y=0 --writers.copc.offset_z=0
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeAll, expect, it } from "vitest";
import { RECORD_BYTES, withDecoder } from "../src/points/decoder.js";
import { serveDecoder } from "./packedPointsFixture.js";

type Laz = {
  _malloc(bytes: number): number;
  _free(at: number): void;
  readonly HEAPU8: Uint8Array;
  readonly ChunkDecoder: new () => {
    open(format: number, recordBytes: number, at: number): void;
    getPoint(to: number): void;
    delete(): void;
  };
};
const { createLazPerf } = createRequire(import.meta.url)("laz-perf") as {
  createLazPerf(): Promise<Laz>;
};

const FILE = new Uint8Array(
  readFileSync(new URL("../../e2e/fixtures/extra.copc.laz", import.meta.url)),
);
const VIEW = new DataView(FILE.buffer, FILE.byteOffset, FILE.byteLength);
/** As in copc.worker.ts. */
const [LAYERS, RECORD_WITHOUT_EXTRA, LAYERS_USED] = [9, 30, 5];

type Node = {
  readonly at: number;
  readonly size: number;
  readonly points: number;
};

/** Every node with points, from the hierarchy that the COPC info, the first record after the header, points to. */
function nodesOf(): Node[] {
  const info = VIEW.getUint16(94, true) + 54;
  const pages = [
    {
      at: Number(VIEW.getBigUint64(info + 40, true)),
      size: Number(VIEW.getBigUint64(info + 48, true)),
    },
  ];
  const nodes: Node[] = [];
  for (const page of pages) {
    for (let entry = page.at; entry < page.at + page.size; entry += 32) {
      const [at, size, points] = [
        Number(VIEW.getBigUint64(entry + 16, true)),
        VIEW.getInt32(entry + 24, true),
        VIEW.getInt32(entry + 28, true),
      ];
      if (points === -1) pages.push({ at, size });
      else if (points > 0) nodes.push({ at, size, points });
    }
  }
  return nodes;
}

/** The part of a node that the worker asks for: up to the end of the layers in use. */
function usedPart(node: Node, recordBytes: number): Uint8Array {
  const layers = LAYERS + recordBytes - RECORD_WITHOUT_EXTRA;
  const head = recordBytes + 4 + layers * 4;
  const sizes = (count: number) =>
    Array.from({ length: count }, (_, layer) =>
      VIEW.getUint32(node.at + recordBytes + 4 + layer * 4, true),
    );
  expect(sizes(layers).reduce((sum, size) => sum + size, head)).toBe(node.size);
  return FILE.subarray(
    node.at,
    node.at + sizes(LAYERS_USED).reduce((sum, size) => sum + size, head),
  );
}

async function byLazPerf(
  laz: Laz,
  node: Node,
  recordBytes: number,
): Promise<Uint8Array> {
  const [source, record] = [laz._malloc(node.size), laz._malloc(recordBytes)];
  laz.HEAPU8.set(FILE.subarray(node.at, node.at + node.size), source);
  const decoder = new laz.ChunkDecoder();
  decoder.open(6, recordBytes, source);
  const result = new Uint8Array(node.points * RECORD_BYTES);
  for (let i = 0; i < node.points; i++) {
    decoder.getPoint(record);
    const point = laz.HEAPU8.subarray(record, record + recordBytes);
    result.set([...point.subarray(0, 15), point[16]!], i * RECORD_BYTES);
  }
  decoder.delete();
  laz._free(source);
  laz._free(record);
  return result;
}

const recordsIn = (bytes: Uint8Array) =>
  Array.from({ length: bytes.length / RECORD_BYTES }, (_, i) =>
    Buffer.from(
      bytes.subarray(i * RECORD_BYTES, (i + 1) * RECORD_BYTES),
    ).toString("hex"),
  ).sort();

beforeAll(serveDecoder);

it("decodes every node of a file with extra bytes from its first five layers alone, as laz-perf does from all of it", async () => {
  const recordBytes = VIEW.getUint16(105, true);
  expect(VIEW.getUint8(104) & 63).toBe(6);
  expect(recordBytes).toBe(RECORD_WITHOUT_EXTRA + 5);
  const nodes = nodesOf();
  expect(nodes.length).toBeGreaterThan(1);
  expect(nodes.reduce((sum, node) => sum + node.points, 0)).toBe(
    Number(VIEW.getBigUint64(247, true)),
  );
  const laz = await createLazPerf();
  for (const node of nodes) {
    const part = usedPart(node, recordBytes);
    expect(part.length).toBeLessThan(node.size);
    const decoded = await withDecoder((decoder) => {
      decoder.decodeCopc(part, node.points, recordBytes, 6, () => {});
      return decoder.records(node.points);
    });
    expect(recordsIn(decoded)).toEqual(
      recordsIn(await byLazPerf(laz, node, recordBytes)),
    );
  }
});
