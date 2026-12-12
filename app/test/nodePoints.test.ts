import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { frameOf, type Triple } from "../src/points/frame.js";
import { OUTSIDE_AT } from "../src/points/decoder.js";
import { NodePoints } from "../src/viewer/nodes/nodePoints.js";

describe("the points of nodes, with metadata bounds narrower than the points", () => {
  const grid = { scale: [0.001, 0.001, 0.001], offset: [0, 0, 0] } as const;
  const node = (x: number) => ({
    boundingBox: new THREE.Box3(
      new THREE.Vector3(x, 0, 0),
      new THREE.Vector3(x + 3000, 3000, 3000),
    ),
  });
  const record = (continues = false) => ({
    points: 10,
    place: { offset: 0n, size: 100n },
    continues,
    children: [],
  });
  const extent = new THREE.Box3(
    new THREE.Vector3(0, 0, 10),
    new THREE.Vector3(6000, 3000, 20),
  );
  const parts = () => {
    const decode = vi.fn(
      async (
        _: ArrayBuffer,
        points: number,
        frame: ReturnType<typeof frameOf>,
      ) => {
        const summary = new Uint32Array(OUTSIDE_AT + 1);
        // Points at heights 0 to 3000 m: outside a frame of the bounds' 10 m to 20 m.
        summary[OUTSIDE_AT] = frame.step[2]! < 0.001 ? 0 : 5;
        return { points, summary, words: new Uint32Array(points * 3) };
      },
    );
    const read = vi.fn(async () => new ArrayBuffer(100));
    return {
      decode,
      read,
      points: new NodePoints({
        files: { read } as never,
        decoders: { decode },
        forWebGL: false,
        grid,
        extent,
        corner: new THREE.Vector3(),
      }),
    };
  };

  it("decode the first node twice, and the others once, in their own boxes", async () => {
    const { decode, points } = parts();
    const signal = new AbortController().signal;
    await points.bring(node(0), record(), signal, () => {});
    const second = await points.bring(node(3000), record(), signal, () => {});
    expect(decode).toHaveBeenCalledTimes(3);
    const box = {
      min: [3000, 0, 0] as Triple,
      max: [6000, 3000, 3000] as Triple,
    };
    expect([...second.frame.numbers]).toEqual([
      ...frameOf(box, box, grid).numbers,
    ]);
  });

  it("do not look for an exact point in a node that was forgotten, whose place is in hierarchy.bin", async () => {
    const { read, points } = parts();
    expect(
      await points.exact(
        node(0),
        record(true),
        [10, 10, 10],
        new AbortController().signal,
      ),
    ).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("take no points and read nothing for a node that has no bytes", async () => {
    const { decode, read, points } = parts();
    const empty = { ...record(), place: { offset: 0n, size: 0n } };
    const loaded = await points.bring(
      node(0),
      empty,
      new AbortController().signal,
      () => {},
    );
    expect([
      loaded.pieces,
      loaded.points,
      read.mock.calls,
      decode.mock.calls,
    ]).toEqual([[], 0, [], []]);
  });

  it("read a node's bytes from octree.bin, and tell when they have come, before they are decoded", async () => {
    const { decode, read, points } = parts();
    const signal = new AbortController().signal;
    const order: string[] = [];
    read.mockImplementation(async () => {
      order.push("read");
      return new ArrayBuffer(100);
    });
    decode.mockImplementation(async (_, count) => {
      order.push("decode");
      return {
        points: count,
        summary: new Uint32Array(OUTSIDE_AT + 1),
        words: new Uint32Array(0),
      };
    });
    const loaded = await points.bring(node(0), record(), signal, () =>
      order.push("come"),
    );
    expect([
      read.mock.calls[0],
      order,
      loaded.pieces.length,
      loaded.points,
    ]).toEqual([
      ["octree.bin", record().place, signal],
      ["read", "come", "decode"],
      1,
      10,
    ]);
  });

  it("do not tell that the bytes have come when the node was given up while they were read", async () => {
    const { read, points } = parts();
    const left = new AbortController();
    read.mockImplementation(async () => {
      left.abort(new Error("Left."));
      return new ArrayBuffer(100);
    });
    const hasCome = vi.fn();
    await expect(
      points.bring(node(0), record(), left.signal, hasCome),
    ).rejects.toThrow("Left.");
    expect(hasCome).not.toHaveBeenCalled();
  });

  it("have the points of a file that unpacks them itself, and add them up", async () => {
    const asked = vi.fn(async () => [{ points: 3 }, { points: 4 }]);
    const points = new NodePoints({
      files: { points: asked } as never,
      decoders: {} as never,
      forWebGL: true,
      grid,
      extent,
      corner: new THREE.Vector3(),
    });
    const signal = new AbortController().signal;
    const hasCome = () => {};
    const loaded = await points.bring(node(0), record(), signal, hasCome);
    expect([loaded.points, loaded.pieces.length]).toEqual([7, 2]);
    expect(asked.mock.calls[0]!.slice(0, 1)).toEqual([record().place]);
    expect(asked.mock.calls[0]!.slice(2)).toEqual([true, signal, hasCome]);
  });

  it("look for an exact point in the bytes of a node that is there, decoded for the words", async () => {
    const { decode, read, points } = parts();
    const signal = new AbortController().signal;
    decode.mockImplementation(async () => ({
      points: 0,
      summary: new Uint32Array(OUTSIDE_AT + 1),
      words: new Uint32Array(0),
    }));
    await points.exact(node(0), record(), [10, 10, 10], signal);
    expect([read.mock.calls[0], decode.mock.calls[0]!.slice(1, 2)]).toEqual([
      ["octree.bin", record().place, signal],
      [10],
    ]);
    expect((decode.mock.calls[0] as unknown[])[4]).toBe(true);
  });

  it("read a node's bytes again from octree.bin when they are decoded again in the node's own box", async () => {
    const { read, points } = parts();
    await points.bring(
      node(0),
      record(),
      new AbortController().signal,
      () => {},
    );
    expect(
      (read.mock.calls as unknown as unknown[][]).map((call) => call[0]),
    ).toEqual(["octree.bin", "octree.bin"]);
  });

  it("look for no exact point in a node that has no bytes", async () => {
    const { read, points } = parts();
    const empty = { ...record(), place: { offset: 0n, size: 0n } };
    expect([
      await points.exact(
        node(0),
        empty,
        [10, 10, 10],
        new AbortController().signal,
      ),
      read.mock.calls,
    ]).toEqual([null, []]);
  });

  /** The frame that the decoder gets for the exact point, in a node as wide as its widest side. */
  const exactFrame = async (min: Triple, max: Triple) => {
    const { decode, points } = parts();
    decode.mockImplementation(async () => ({
      points: 0,
      summary: new Uint32Array(OUTSIDE_AT + 1),
      words: new Uint32Array(0),
    }));
    await points.exact(
      {
        boundingBox: new THREE.Box3(
          new THREE.Vector3(...min),
          new THREE.Vector3(...max),
        ),
      },
      record(),
      [10, 10, 10],
      new AbortController().signal,
    );
    return [
      ...(
        decode.mock.calls[0] as unknown as [
          unknown,
          unknown,
          { numbers: Float64Array },
        ]
      )[2].numbers,
    ];
  };

  it.each([
    ["x", [100, 200, 300], [100100, 1200, 1300]],
    ["y", [100, 200, 300], [1100, 100200, 1300]],
    ["z", [100, 200, 300], [1100, 1200, 100300]],
  ] as const)(
    "look again around the exact point as in a cube as wide as the node's widest side, here %s",
    async (_, min, max) => {
      expect(await exactFrame(min, max)).toEqual(
        await exactFrame([0, 0, 0], [100000, 100000, 100000]),
      );
    },
  );
});
