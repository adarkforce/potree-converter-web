import * as THREE from "three";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { GpuPoints } from "../src/viewer/gpu/gpuPoints.js";
import { PAGE_POINTS } from "../src/viewer/gpu/pagePool.js";
import type { GpuCull } from "../src/viewer/gpu/gpuCull.js";
import type { GeometryNode } from "../src/viewer/nodes/nodeTree.js";
import type { Loaded } from "../src/viewer/nodes/nodePoints.js";

beforeAll(() => {
  (globalThis as Record<string, unknown>).GPUBufferUsage ??= {
    STORAGE: 0x80,
    COPY_DST: 0x8,
  };
});

/** Uncoloured points are 12 bytes, so a page is 12,288 bytes. */
const PAGE_BYTES = PAGE_POINTS * 12;
/** A GPU that allows one page in each of its eight banks. */
const ONE_PAGE_BANKS = 8 * PAGE_BYTES;
const STORAGE_AND_COPY = 0x80 | 0x8;

function setUp(
  options: {
    mostBytes?: number;
    coloured?: boolean;
    memoryError?: unknown;
  } = {},
) {
  const created: { label: string; size: number; usage: number }[] = [];
  const buffers: { destroy: ReturnType<typeof vi.fn> }[] = [];
  const groups: unknown[] = [];
  const writes: {
    buffer: unknown;
    offset: number;
    data: Uint32Array;
    from: number;
    count: number;
  }[] = [];
  const device = {
    createBuffer: (descriptor: (typeof created)[number]) => {
      created.push(descriptor);
      const buffer = { destroy: vi.fn() };
      buffers.push(buffer);
      return buffer;
    },
    createBindGroup: (descriptor: unknown) => {
      groups.push(descriptor);
      return { descriptor };
    },
    pushErrorScope: vi.fn(),
    popErrorScope: () => Promise.resolve(options.memoryError ?? null),
    queue: {
      writeBuffer: (
        buffer: unknown,
        offset: number,
        data: Uint32Array,
        from: number,
        count: number,
      ) => writes.push({ buffer, offset, data, from, count }),
    },
  };
  const measured: {
    perPoint: number;
    entries: number[];
    culled: unknown;
  }[] = [];
  const culledCalls: { pages: number; culled: unknown }[] = [];
  const held: { points: unknown; pages: unknown; pagesPerBank: number }[] = [];
  const culling = {
    hold: (points: unknown, pages: unknown, pagesPerBank: number) => {
      held.push({ points, pages, pagesPerBank });
      return { buffers: [{ destroy: vi.fn() }, { destroy: vi.fn() }] };
    },
    measure: (
      _pass: unknown,
      perPoint: number,
      culled: unknown,
      written: Uint32Array,
      count: number,
    ) =>
      measured.push({
        perPoint,
        entries: [...written.subarray(0, count)],
        culled,
      }),
    cull: (_pass: unknown, _view: unknown, culled: unknown, pages: number) =>
      culledCalls.push({ pages, culled }),
  };
  const onRefused = vi.fn();
  const layout = {} as GPUBindGroupLayout;
  const points = new GpuPoints(
    device as unknown as GPUDevice,
    layout,
    culling as unknown as GpuCull,
    options.coloured ?? false,
    options.mostBytes ?? 1 << 26,
    onRefused,
  );
  return {
    points,
    device,
    created,
    buffers,
    groups,
    writes,
    measured,
    culledCalls,
    held,
    onRefused,
    layout,
  };
}

const node = (x = 0) =>
  ({
    boundingBox: new THREE.Box3(
      new THREE.Vector3(x, 0, 0),
      new THREE.Vector3(x + 1, 1, 1),
    ),
  }) as unknown as GeometryNode;

const START = [0.5, 1.5, 2.5];
const STEP = [1, 2, 3];
/** What a node of so many points is given: the pieces are those of words. */
function loaded(
  pointCount: number,
  ...pieces: { points: number; words: Uint32Array }[]
): Loaded {
  return {
    pieces,
    points: pointCount,
    frame: { start: START, step: STEP },
  } as unknown as Loaded;
}
const wordsOf = (points: number, perPoint = 3) =>
  Uint32Array.from({ length: points * perPoint }, (_, i) => i);

describe("GpuPoints sizes", () => {
  it.each([
    { coloured: false, bytes: 12 },
    { coloured: true, bytes: 16 },
  ])(
    "takes $bytes bytes a point when coloured is $coloured",
    ({ coloured, bytes }) => {
      expect(setUp({ coloured }).points.bytesPerPoint).toBe(bytes);
    },
  );

  it("takes whole pages for a node, 3 pages of 12,288 bytes for 2,049 points", () => {
    expect(setUp().points.bytesOf(2049)).toBe(3 * PAGE_BYTES);
  });

  it("gives a first bank of an eighth of the most bytes, in whole pages", () => {
    const { points, created } = setUp({ mostBytes: 1 << 26 });
    points.add(node(), loaded(1));
    expect(created).toEqual([
      { label: "points", size: 682 * PAGE_BYTES, usage: STORAGE_AND_COPY },
      { label: "pages", size: 682 * 8, usage: STORAGE_AND_COPY },
    ]);
  });

  it("gives banks of at most 128 MiB, however much the GPU allows", () => {
    const { points, created } = setUp({ mostBytes: 2 ** 32 });
    points.add(node(), loaded(1));
    expect(created[0]!.size).toBe(10_922 * PAGE_BYTES);
  });

  it("gives a bank of one page when the GPU allows less than that", () => {
    const { points, created } = setUp({ mostBytes: 1 });
    points.add(node(), loaded(1));
    expect(created[0]!.size).toBe(PAGE_BYTES);
  });

  it("holds as many pages as fit in the most bytes, in 9 banks of 682 pages for 64 MiB", () => {
    const { points } = setUp({ mostBytes: 1 << 26 });
    expect([
      points.add(node(), loaded(9 * 682 * PAGE_POINTS)),
      points.add(node(), loaded(1)),
    ]).toEqual([true, false]);
  });

  it("holds eight banks of one page when the GPU allows that and no more", () => {
    const { points } = setUp({ mostBytes: ONE_PAGE_BANKS });
    expect([
      points.add(node(), loaded(8 * PAGE_POINTS)),
      points.add(node(), loaded(1)),
    ]).toEqual([true, false]);
  });
});

describe("GpuPoints.add", () => {
  it("is refused when there is no room, and leaves nothing of the node", () => {
    const { points } = setUp({ mostBytes: ONE_PAGE_BANKS });
    const refused = node();
    expect([
      points.add(refused, loaded(9 * PAGE_POINTS)),
      points.placeOf(refused),
    ]).toEqual([false, undefined]);
  });

  it("does not tell that the pictures have changed when it is refused", () => {
    const { points } = setUp({ mostBytes: ONE_PAGE_BANKS });
    points.add(node(), loaded(9 * PAGE_POINTS));
    expect(points.hasChanged).toBe(false);
  });

  it("holds the pages, the points, the start and the step of a node", () => {
    const { points } = setUp();
    const held = node();
    points.add(held, loaded(1500));
    expect(points.placeOf(held)).toEqual({
      pages: Uint32Array.from([0, 1]),
      points: 1500,
      start: START,
      step: STEP,
    });
  });

  it("tells that the pictures have changed", () => {
    const { points } = setUp();
    points.add(node(), loaded(1));
    expect(points.hasChanged).toBe(true);
  });

  it("asks the GPU to say if it ran out of memory, around the bank that it makes", () => {
    const { points, device } = setUp();
    points.add(node(), loaded(1));
    expect(device.pushErrorScope).toHaveBeenCalledWith("out-of-memory");
  });

  it("binds the points and the pages of a bank, in that order, to the layout", () => {
    const { points, groups, buffers, layout } = setUp();
    points.add(node(), loaded(1));
    expect(groups).toEqual([
      {
        layout,
        entries: [
          { binding: 0, resource: { buffer: buffers[0] } },
          { binding: 1, resource: { buffer: buffers[1] } },
        ],
      },
    ]);
  });

  it("gives each bank room for its pages: a list of two numbers for each, the pages to measure, and their points", () => {
    const { points } = setUp();
    points.add(node(), loaded(1));
    const [bank] = points.banks;
    expect([
      bank!.list.length,
      bank!.written.length,
      bank!.pointsIn.length,
    ]).toEqual([2 * 682, 682, 682]);
  });

  it("lets the culling hold the buffers of each bank", () => {
    const { points, held, buffers } = setUp();
    points.add(node(), loaded(1));
    expect(held).toEqual([
      { points: buffers[0], pages: buffers[1], pagesPerBank: 682 },
    ]);
  });

  /** After a task, every promise that the GPU's answers settle has run, however many steps they take. */
  const everythingSettled = () =>
    new Promise((resolve) => setTimeout(resolve, 0));

  it("calls the refusal when the GPU says that it ran out of memory", async () => {
    const { points, onRefused } = setUp({ memoryError: { message: "full" } });
    points.add(node(), loaded(1));
    await everythingSettled();
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it("does not call the refusal when the GPU has memory", async () => {
    const { points, onRefused } = setUp();
    points.add(node(), loaded(1));
    await everythingSettled();
    expect(onRefused).not.toHaveBeenCalled();
  });
});

describe("GpuPoints writing", () => {
  it("writes the words of pages that follow each other at once, in one call", () => {
    const { points, writes, buffers } = setUp();
    const words = wordsOf(1500);
    points.add(node(), loaded(1500, { points: 1500, words }));
    expect(writes).toEqual([
      { buffer: buffers[0], offset: 0, data: words, from: 0, count: 4500 },
    ]);
  });

  it("writes a piece after the one before it, from the place where that ended in its page", () => {
    const { points, writes, buffers } = setUp();
    const [first, second] = [wordsOf(300), wordsOf(800)];
    points.add(
      node(),
      loaded(
        1100,
        { points: 300, words: first },
        { points: 800, words: second },
      ),
    );
    expect(writes).toEqual([
      { buffer: buffers[0], offset: 0, data: first, from: 0, count: 900 },
      {
        buffer: buffers[0],
        offset: 300 * 12,
        data: second,
        from: 0,
        count: 2400,
      },
    ]);
  });

  it("writes a piece of vertices as nothing, and the one after it from the start", () => {
    const { points, writes, buffers } = setUp();
    const words = wordsOf(10);
    points.add(
      node(),
      loaded(10, { points: 5, vertices: {} } as never, { points: 10, words }),
    );
    expect(writes).toEqual([
      { buffer: buffers[0], offset: 0, data: words, from: 0, count: 30 },
    ]);
  });

  it("writes with 16 bytes a point when the points are coloured", () => {
    const { points, writes, buffers } = setUp({ coloured: true });
    const [first, second] = [wordsOf(100, 4), wordsOf(50, 4)];
    points.add(
      node(),
      loaded(150, { points: 100, words: first }, { points: 50, words: second }),
    );
    expect(writes).toEqual([
      { buffer: buffers[0], offset: 0, data: first, from: 0, count: 400 },
      { buffer: buffers[0], offset: 1600, data: second, from: 0, count: 200 },
    ]);
  });

  it("writes in one call per bank when pages do not follow each other in one bank", () => {
    const { points, writes, buffers } = setUp({ mostBytes: ONE_PAGE_BANKS });
    const words = wordsOf(2 * PAGE_POINTS);
    points.add(
      node(),
      loaded(2 * PAGE_POINTS, { points: 2 * PAGE_POINTS, words }),
    );
    expect(writes).toEqual([
      { buffer: buffers[2], offset: 0, data: words, from: 0, count: 3072 },
      { buffer: buffers[0], offset: 0, data: words, from: 3072, count: 3072 },
    ]);
  });
});

describe("GpuPoints writing in banks of two pages", () => {
  const TWO_PAGE_BANKS = 16 * PAGE_BYTES;

  it("writes pages that follow each other in a bank at once, and the one in another bank apart", () => {
    const { points, writes, buffers } = setUp({ mostBytes: TWO_PAGE_BANKS });
    const words = wordsOf(3 * PAGE_POINTS);
    points.add(
      node(),
      loaded(3 * PAGE_POINTS, { points: 3 * PAGE_POINTS, words }),
    );
    expect(writes).toEqual([
      { buffer: buffers[2], offset: 0, data: words, from: 0, count: 6144 },
      { buffer: buffers[0], offset: 0, data: words, from: 6144, count: 3072 },
    ]);
  });

  it("writes a second piece from where the first ended, across two writes", () => {
    const { points, writes, buffers } = setUp({ mostBytes: TWO_PAGE_BANKS });
    const [first, second] = [wordsOf(300), wordsOf(2700)];
    points.add(
      node(),
      loaded(
        3000,
        { points: 300, words: first },
        { points: 2700, words: second },
      ),
    );
    expect(writes).toEqual([
      { buffer: buffers[2], offset: 0, data: first, from: 0, count: 900 },
      { buffer: buffers[2], offset: 3600, data: second, from: 0, count: 5244 },
      { buffer: buffers[0], offset: 0, data: second, from: 5244, count: 2856 },
    ]);
  });

  it("writes apart two pages that follow each other as numbers but are in two banks", () => {
    const { points, writes, buffers } = setUp({ mostBytes: TWO_PAGE_BANKS });
    const [first, other] = [node(), node()];
    points.add(first, loaded(3 * PAGE_POINTS));
    points.add(other, loaded(PAGE_POINTS));
    points.remove(first);
    points.remove(other);
    writes.length = 0;
    const words = wordsOf(2 * PAGE_POINTS);
    points.add(
      node(),
      loaded(2 * PAGE_POINTS, { points: 2 * PAGE_POINTS, words }),
    );
    expect(writes).toEqual([
      {
        buffer: buffers[0],
        offset: PAGE_BYTES,
        data: words,
        from: 0,
        count: 3072,
      },
      { buffer: buffers[2], offset: 0, data: words, from: 3072, count: 3072 },
    ]);
  });
});

describe("GpuPoints.remove", () => {
  it("forgets the node and tells that the pictures have changed", () => {
    const { points } = setUp();
    const gone = node();
    points.add(gone, loaded(1));
    points.list([gone]);
    points.remove(gone);
    expect([points.placeOf(gone), points.hasChanged]).toEqual([
      undefined,
      true,
    ]);
  });

  it("changes nothing for a node that it does not hold", () => {
    const { points } = setUp();
    points.remove(node());
    expect(points.hasChanged).toBe(false);
  });

  it("gives the pages of the node to the next one", () => {
    const { points } = setUp({ mostBytes: ONE_PAGE_BANKS });
    const gone = node();
    const next = node();
    points.add(gone, loaded(8 * PAGE_POINTS));
    points.remove(gone);
    expect(points.add(next, loaded(8 * PAGE_POINTS))).toBe(true);
  });
});

describe("GpuPoints.cull", () => {
  const pass = {} as GPUComputePassEncoder;
  const view = {} as GPUBindGroup;

  it("measures the new pages with the number of points in each, in the upper half of their word", () => {
    const { points, measured } = setUp();
    points.add(node(), loaded(1500));
    points.cull(pass, view);
    expect(measured).toEqual([
      {
        perPoint: 3,
        entries: [0 | (1024 << 16), 1 | (476 << 16)],
        culled: points.banks[0]!.culled,
      },
    ]);
  });

  it("measures a page once, with its points as they are now, when it came and went before the next picture", () => {
    const { points, measured } = setUp();
    const gone = node();
    points.add(gone, loaded(1024));
    points.remove(gone);
    points.add(node(), loaded(500));
    points.cull(pass, view);
    expect(measured.map(({ entries }) => entries)).toEqual([[0 | (500 << 16)]]);
  });

  it("measures the pages of a coloured cloud by four words a point", () => {
    const { points, measured } = setUp({ coloured: true });
    points.add(node(), loaded(10));
    points.cull(pass, view);
    expect(measured.map(({ perPoint }) => perPoint)).toEqual([4]);
  });

  it("measures nothing a second time", () => {
    const { points, measured } = setUp();
    points.add(node(), loaded(10));
    points.cull(pass, view);
    points.cull(pass, view);
    expect(measured.length).toBe(1);
  });

  it("measures nothing when no page is new", () => {
    const { points, measured } = setUp();
    points.add(node(), loaded(10));
    points.cull(pass, view);
    measured.length = 0;
    points.cull(pass, view);
    expect(measured).toEqual([]);
  });

  it("culls only the pages that are listed", () => {
    const { points, culledCalls } = setUp();
    const held = node();
    points.add(held, loaded(1500));
    points.cull(pass, view);
    expect(culledCalls).toEqual([]);
    points.list([held]);
    points.cull(pass, view);
    expect(culledCalls).toEqual([
      { pages: 2, culled: points.banks[0]!.culled },
    ]);
  });
});

describe("GpuPoints.list", () => {
  it("lists each page of a node with the index of the node and the points of the page", () => {
    const { points } = setUp();
    const [a, b] = [node(), node(10)];
    points.add(a, loaded(1500));
    points.add(b, loaded(100));
    points.list([b, a]);
    const [bank] = points.banks;
    expect([...bank!.list.subarray(0, bank!.pages * 2)]).toEqual([
      0,
      2 | (100 << 16),
      1,
      0 | (1024 << 16),
      1,
      1 | (476 << 16),
    ]);
  });

  it("lists the pages of each bank in its own list, with their number in the bank", () => {
    const { points } = setUp({ mostBytes: ONE_PAGE_BANKS });
    const held = node();
    points.add(held, loaded(1500));
    points.list([held]);
    expect(
      points.banks.map((bank) => [
        bank.pages,
        [...bank.list.subarray(0, bank.pages * 2)],
      ]),
    ).toEqual([
      [1, [0, 0 | (476 << 16)]],
      [1, [0, 0 | (1024 << 16)]],
    ]);
  });

  it("writes each list that has pages to the buffer of its bank, and no other", () => {
    const { points, writes, buffers } = setUp({ mostBytes: ONE_PAGE_BANKS });
    const held = node();
    points.add(held, loaded(1500));
    const before = writes.length;
    points.list([held]);
    expect(
      writes.slice(before).map(({ buffer, offset, from, count }) => ({
        buffer,
        offset,
        from,
        count,
      })),
    ).toEqual([
      { buffer: buffers[1], offset: 0, from: 0, count: 2 },
      { buffer: buffers[3], offset: 0, from: 0, count: 2 },
    ]);
  });

  it("writes nothing when nothing is listed", () => {
    const { points, writes } = setUp();
    points.add(node(), loaded(10));
    points.list([]);
    expect(writes).toEqual([]);
  });

  it("leaves out a node that is not held", () => {
    const { points } = setUp();
    points.add(node(), loaded(10));
    points.list([node(5)]);
    expect(points.banks[0]!.pages).toBe(0);
  });

  it("tells that the pictures are listed", () => {
    const { points } = setUp();
    const held = node();
    points.add(held, loaded(10));
    points.list([held]);
    expect(points.hasChanged).toBe(false);
  });

  it("lists nothing again after the nodes are gone", () => {
    const { points } = setUp();
    const held = node();
    points.add(held, loaded(10));
    points.list([held]);
    points.list([]);
    expect(points.banks[0]!.pages).toBe(0);
  });
});

describe("GpuPoints.destroy", () => {
  it("destroys the buffers of the points, of the pages, and those of the culling", () => {
    const { points, buffers } = setUp();
    points.add(node(), loaded(10));
    const [{ culled }] = points.banks as unknown as [
      { culled: { buffers: { destroy: ReturnType<typeof vi.fn> }[] } },
    ];
    points.destroy();
    expect(
      [...buffers, ...culled.buffers].map(
        ({ destroy }) => destroy.mock.calls.length,
      ),
    ).toEqual([1, 1, 1, 1]);
  });
});
