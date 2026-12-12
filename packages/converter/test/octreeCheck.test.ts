import { describe, expect, it } from "vitest";
import { checkOctree } from "../src/storage/octreeCheck.js";

const PROXY = 2;
type Node = {
  type?: number;
  mask?: number;
  points?: number;
  offset?: number;
  size?: number;
};

function records(...nodes: Node[]): Uint8Array {
  const view = new DataView(new ArrayBuffer(nodes.length * 22));
  nodes.forEach(
    ({ type = 0, mask = 0, points = 0, offset = 0, size = 0 }, i) => {
      view.setUint8(i * 22, type);
      view.setUint8(i * 22 + 1, mask);
      view.setUint32(i * 22 + 2, points, true);
      view.setBigUint64(i * 22 + 6, BigInt(offset), true);
      view.setBigUint64(i * 22 + 14, BigInt(size), true);
    },
  );
  return new Uint8Array(view.buffer);
}

const metadata = (firstRecords: number) =>
  new TextEncoder().encode(
    JSON.stringify({ hierarchy: { firstChunkSize: firstRecords * 22 } }),
  );
const root: Node = { mask: 0b101, points: 5, size: 50 };
const leaf: Node = { type: 1, points: 3, offset: 50, size: 30 };

describe("checkOctree", () => {
  it("counts the points of a tree in one chunk", () => {
    expect(
      checkOctree({
        metadata: metadata(3),
        hierarchy: records(root, leaf, leaf),
        octreeBytes: 80,
      }),
    ).toEqual({
      ok: true,
      points: 11,
      nodes: 3,
    });
  });

  it("follows proxies and ignores the chunks nothing points to", () => {
    const proxy: Node = { type: PROXY, offset: 4 * 22, size: 22 };
    const hierarchy = records(
      root,
      leaf,
      proxy,
      { ...leaf, points: 1000 },
      { ...leaf, points: 4 },
    );
    expect(
      checkOctree({ metadata: metadata(3), hierarchy, octreeBytes: 80 }),
    ).toEqual({ ok: true, points: 12, nodes: 3 });
  });

  it("does not count points without bytes", () => {
    expect(
      checkOctree({
        metadata: metadata(3),
        hierarchy: records({ ...root, size: 0 }, leaf, leaf),
        octreeBytes: 80,
      }),
    ).toEqual({ ok: true, points: 6, nodes: 3 });
  });

  it.each([
    [
      "a missing record",
      {
        metadata: metadata(2),
        hierarchy: records(root, leaf),
        octreeBytes: 80,
      },
      "hierarchy.bin does not match its own tree",
    ],
    [
      "a short hierarchy",
      {
        metadata: metadata(3),
        hierarchy: records(root, leaf),
        octreeBytes: 80,
      },
      "hierarchy.bin is cut short",
    ],
    [
      "a short octree",
      {
        metadata: metadata(3),
        hierarchy: records(root, leaf, leaf),
        octreeBytes: 79,
      },
      "octree.bin is cut short",
    ],
    [
      "no points",
      { metadata: metadata(1), hierarchy: records({}), octreeBytes: 0 },
      "the octree holds no points",
    ],
    [
      "broken metadata",
      {
        metadata: new Uint8Array([123]),
        hierarchy: records(root),
        octreeBytes: 0,
      },
      "metadata.json does not parse",
    ],
    [
      "other metadata",
      {
        metadata: new TextEncoder().encode("{}"),
        hierarchy: records(root),
        octreeBytes: 0,
      },
      "metadata.json does not describe the hierarchy",
    ],
    [
      "an empty first chunk",
      {
        metadata: metadata(0),
        hierarchy: records(root, leaf, leaf),
        octreeBytes: 80,
      },
      "hierarchy.bin is cut short",
    ],
    [
      "a first chunk that is not whole records",
      {
        metadata: new TextEncoder().encode(
          JSON.stringify({ hierarchy: { firstChunkSize: 23 } }),
        ),
        hierarchy: records(root, leaf, leaf),
        octreeBytes: 80,
      },
      "hierarchy.bin is cut short",
    ],
    [
      "two proxies to one chunk",
      {
        metadata: metadata(3),
        hierarchy: records(
          { ...root, mask: 0b11 },
          { type: PROXY, offset: 3 * 22, size: 22 },
          { type: PROXY, offset: 3 * 22, size: 22 },
          leaf,
        ),
        octreeBytes: 80,
      },
      "two nodes share one part of hierarchy.bin",
    ],
    [
      "a loop",
      {
        metadata: metadata(1),
        hierarchy: records({ type: PROXY, offset: 0, size: 22 }),
        octreeBytes: 0,
      },
      "two nodes share one part of hierarchy.bin",
    ],
  ])("finds %s and says what is wrong", (_name, files, reason) => {
    expect(checkOctree(files)).toEqual({ ok: false, reason });
  });
});
