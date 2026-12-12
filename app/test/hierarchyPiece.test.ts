import { describe, expect, it } from "vitest";
import { HierarchyPiece } from "../src/viewer/nodes/hierarchyPiece.js";

type Row = readonly [
  type: number,
  mask: number,
  points: number,
  offset: bigint,
  size: bigint,
];

function piece(rows: readonly Row[]): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(rows.length * 22));
  rows.forEach(([type, mask, points, offset, size], i) => {
    view.setUint8(i * 22, type);
    view.setUint8(i * 22 + 1, mask);
    view.setUint32(i * 22 + 2, points, true);
    view.setBigInt64(i * 22 + 6, offset, true);
    view.setBigInt64(i * 22 + 14, size, true);
  });
  return view.buffer;
}

describe("HierarchyPiece", () => {
  const FAR = 2n ** 60n + 1n;
  const read = new HierarchyPiece(
    piece([
      [0, 0b10000010, 10, 0n, 100n],
      [0, 0b00000001, 20, 100n, 200n],
      // Its mask is of its own piece, whose nodes are not here.
      [2, 0b11111111, 30, 22n, 44n],
      [1, 0, 40, FAR, 400n],
    ]),
  );

  it("finds the children of a node in the records that follow, by octant", () => {
    expect(read.read(0).children).toEqual([
      { octant: 1, record: 1 },
      { octant: 7, record: 2 },
    ]);
  });

  it("finds the children of a later node after those of the ones before it", () => {
    expect(read.read(1).children).toEqual([{ octant: 0, record: 3 }]);
  });

  it("reads a node that continues in another piece as having no children here", () => {
    expect(read.read(2)).toEqual({
      continues: true,
      points: 30,
      place: { offset: 22n, size: 44n },
      children: [],
    });
  });

  it("keeps a place beyond 2^53 exact", () => {
    expect(read.read(3).place.offset).toBe(FAR);
  });

  it("refuses a piece whose masks name more nodes than it has", () => {
    expect(
      () =>
        new HierarchyPiece(
          piece([
            [0, 0b11, 10, 0n, 100n],
            [1, 0, 10, 0n, 100n],
          ]),
        ),
    ).toThrow("does not describe the nodes it holds");
  });

  it.each([30, 0])(
    "refuses a piece of %s bytes, not whole records",
    (bytes) => {
      expect(() => new HierarchyPiece(new ArrayBuffer(bytes))).toThrow(
        "incomplete",
      );
    },
  );
});
