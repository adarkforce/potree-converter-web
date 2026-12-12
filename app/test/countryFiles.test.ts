import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RECORD_BYTES,
  childMaskOf,
  offsetOf,
  pointsOf,
  sizeOf,
} from "potree-converter-web/internal/hierarchy";
import { CountryFiles, frameIn } from "../src/country/countryFiles.js";
import { childOf, numberOf, type Cell } from "../src/country/countryOctree.js";
import type { Frame } from "../src/points/frame.js";

const read = (country: string) =>
  readFileSync(new URL(`../public/countries/${country}.bin`, import.meta.url));
const LIST = gunzipSync(read("netherlands"));
const DEEPEST = 4;

/** An index whose nodes cover the ground down to the fourth level. */
function groundPage(): ArrayBuffer {
  const keys = Array.from({ length: DEEPEST + 1 }, (_, depth) => depth).flatMap(
    (depth) =>
      Array.from({ length: 4 ** depth }, (_, i) => [
        depth,
        i % 2 ** depth,
        Math.floor(i / 2 ** depth),
        0,
      ]),
  );
  const view = new DataView(new ArrayBuffer(keys.length * 32));
  keys.forEach((key, i) => {
    key.forEach((value, field) =>
      view.setInt32(i * 32 + field * 4, value, true),
    );
    view.setBigUint64(i * 32 + 16, 1000n, true);
    view.setInt32(i * 32 + 24, 100, true);
    view.setInt32(i * 32 + 28, 40_000, true);
  });
  return view.buffer;
}

/** Cells of a level on the ground, between two corners in metres. */
function cells(
  level: number,
  [x0, x1]: readonly [number, number],
  [y0, y1]: readonly [number, number],
): Cell[] {
  const side = 400_000 / 2 ** level;
  const range = (from: number, to: number, start: number) => {
    const [first, last] = [from, to].map((value) =>
      Math.floor((value - start) / side),
    ) as [number, number];
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
  };
  return range(x0, x1, -50_000).flatMap((x) =>
    range(y0, y1, 250_000).map((y) => ({ level, x, y, z: 0 })),
  );
}

const childrenOf = async (files: CountryFiles, cell: Cell) =>
  new DataView(
    await files.read(
      "hierarchy.bin",
      { offset: numberOf(cell), size: 1n },
      new AbortController().signal,
    ),
  ).getUint8(1);

/** Workers that are started, and those of them that were stopped. */
function stubWorkers(): { started: number; stopped: number } {
  const count = { started: 0, stopped: 0 };
  vi.stubGlobal(
    "Worker",
    class {
      onmessage = null;
      onerror = null;
      constructor() {
        count.started++;
      }
      postMessage() {}
      terminate() {
        count.stopped++;
      }
    },
  );
  return count;
}

/** The Netherlands, with the same small index in every file. The answers to questions asked together do not come in their order. */
function serveIndexes(
  page: ArrayBuffer,
  together: () => boolean = () => false,
): void {
  stubWorkers();
  const list = withIndexOf(page.byteLength);
  let asked = 0;
  vi.stubGlobal("fetch", async (address: string) => {
    if (address === "list.json")
      return { ok: true, arrayBuffer: async () => list.slice(0) };
    if (together())
      await new Promise((resolve) => setTimeout(resolve, (asked++ * 7) % 23));
    return { status: 206, arrayBuffer: async () => page.slice(0) };
  });
}

/** The list of the Netherlands, with an index of so many bytes at the beginning of each file. */
function withIndexOf(size: number): ArrayBuffer {
  const length = LIST.readUInt32LE(0);
  const header = JSON.parse(LIST.subarray(4, 4 + length).toString()) as {
    files: number;
    columns: string[];
    overview: { index: number[] };
  };
  const text = new TextEncoder().encode(
    JSON.stringify({
      ...header,
      overview: { ...header.overview, index: [0, size] },
    }).padEnd(length + 16, " "),
  );
  const columns = new Int32Array(
    LIST.buffer.slice(
      LIST.byteOffset + 4 + length,
      LIST.byteOffset + LIST.byteLength,
    ),
  );
  const column = (name: string) =>
    columns.subarray(
      header.columns.indexOf(name) * header.files,
      (header.columns.indexOf(name) + 1) * header.files,
    );
  column("indexAt").fill(0);
  column("indexAtGB").fill(0);
  column("indexSize").fill(0)[0] = size;
  const bytes = new Uint8Array(4 + text.length + columns.byteLength);
  new DataView(bytes.buffer).setUint32(0, text.length, true);
  bytes.set(text, 4);
  bytes.set(new Uint8Array(columns.buffer), 4 + text.length);
  return bytes.buffer;
}

describe("a country's workers", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("start one while the list comes, and no other before nodes need them", async () => {
    const workers = stubWorkers();
    let answer: ((list: ArrayBuffer) => void) | null = null;
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      arrayBuffer: () =>
        new Promise<ArrayBuffer>((resolve) => {
          answer = resolve;
        }),
    }));
    const opening = CountryFiles.open("list.json", 4);
    await vi.waitFor(() => expect(answer).not.toBeNull());
    expect(workers.started).toBe(1);
    answer!(
      LIST.buffer.slice(LIST.byteOffset, LIST.byteOffset + LIST.byteLength),
    );
    const files = await opening;
    expect(workers.started).toBe(1);
    files.close();
    expect(workers.stopped).toBe(1);
  });

  it("ask for no page of an index before a cell needs it", async () => {
    serveIndexes(groundPage());
    const served = globalThis.fetch;
    const pages = vi.fn(served);
    vi.stubGlobal("fetch", (address: string) =>
      address === "list.json" ? served(address) : pages(address),
    );
    const files = await CountryFiles.open("list.json", 1);
    expect(pages).not.toHaveBeenCalled();
    expect(await childrenOf(files, { level: 0, x: 0, y: 0, z: 0 })).toBe(
      0b01010101,
    );
    expect(pages).toHaveBeenCalledTimes(1);
  });

  it("stop with the reading of its indexes when the country is closed", async () => {
    serveIndexes(groundPage());
    const served = globalThis.fetch;
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", (address: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return served(address);
    });
    const files = await CountryFiles.open("list.json", 1);
    const reading = childrenOf(files, { level: 0, x: 0, y: 0, z: 0 }).catch(
      () => null,
    );
    await vi.waitFor(() => expect(signals.length).toBeGreaterThan(0));
    files.close();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    await reading;
  });

  it("are stopped when the list cannot be read", async () => {
    const workers = stubWorkers();
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      arrayBuffer: async () => new Uint8Array(8).buffer,
    }));
    await expect(CountryFiles.open("list.json", 4)).rejects.toThrow(
      "not known here",
    );
    expect(workers).toEqual({ started: 1, stopped: 1 });
  });
});

describe("a country of more files than it keeps the indexes of", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("finds the same children for many cells at a time as for one", async () => {
    let together = false;
    serveIndexes(groundPage(), () => together);
    const near = cells(7, [110_000, 135_000], [475_000, 500_000]);
    const far = cells(6, [60_000, 260_000], [400_000, 560_000]);
    const all = Array.from(
      { length: Math.max(near.length, far.length) },
      (_, i) => [near[i], far[i]],
    )
      .flat()
      .filter((cell) => cell !== undefined);
    const alone = await CountryFiles.open("list.json", 1);
    const expected: number[] = [];
    for (const cell of all) expected.push(await childrenOf(alone, cell));
    together = true;
    const another = await CountryFiles.open("list.json", 1);
    const found = await Promise.all(
      all.map((cell) => childrenOf(another, cell)),
    );
    expect(expected.some((mask) => mask > 0)).toBe(true);
    expect(found).toEqual(expected);
  });
});

describe("a country's index", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is refused when half of it came", async () => {
    const page = groundPage();
    serveIndexes(page);
    const whole = globalThis.fetch;
    vi.stubGlobal("fetch", async (address: string) =>
      address === "list.json"
        ? whole(address)
        : { status: 206, arrayBuffer: async () => page.slice(0, 96) },
    );
    const files = await CountryFiles.open("list.json", 1);
    await expect(
      childrenOf(files, cells(7, [120_000, 121_000], [485_000, 486_000])[0]!),
    ).rejects.toThrow("96 bytes came instead of");
  });

  it("is refused when other bytes came", async () => {
    const other = new Uint8Array(groundPage()).fill(7).buffer;
    serveIndexes(other);
    const files = await CountryFiles.open("list.json", 1);
    await expect(
      childrenOf(files, cells(7, [120_000, 121_000], [485_000, 486_000])[0]!),
    ).rejects.toThrow("not a page");
  });
});

describe("the points of a cell over several files", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("have come when the bytes of every file's node have, once, and before they are decoded", async () => {
    serveIndexes(groundPage());
    const posted: { id: number }[] = [];
    const workers: {
      onmessage: ((event: { data: unknown }) => void) | null;
    }[] = [];
    vi.stubGlobal(
      "Worker",
      class {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        constructor() {
          workers.push(this);
        }
        postMessage(message: unknown) {
          if (
            typeof message === "object" &&
            message !== null &&
            "node" in message
          )
            posted.push(message as unknown as { id: number });
        }
        terminate() {}
      },
    );
    const files = await CountryFiles.open("list.json", 1);
    const cell = cells(7, [120_000, 121_000], [485_000, 486_000])[0]!;
    const frame = {
      start: [0, 0, 0],
      step: [1, 1, 1],
      numbers: new Float64Array(16),
    } as const;
    const hasCome = vi.fn();
    const pieces = files.points(
      { offset: numberOf(cell), size: 1n },
      frame,
      false,
      new AbortController().signal,
      hasCome,
    );
    await vi.waitFor(() => expect(posted.length).toBeGreaterThan(1));
    const answer = (data: unknown) => workers[0]!.onmessage!({ data });
    for (const { id } of posted.slice(0, -1)) answer({ came: id });
    answer({ came: posted[0]!.id });
    answer({ read: 1000 });
    expect(hasCome).not.toHaveBeenCalled();
    answer({ came: posted.at(-1)!.id });
    expect(hasCome).toHaveBeenCalledTimes(1);
    for (const { id } of posted) answer({ id, packed: { points: 0 } });
    expect(await pieces).toEqual([]);
    expect(hasCome).toHaveBeenCalledTimes(1);
  });
});

/** The records that a cell is answered with: its own and then each child's, as [type, mask, points, cell, size]. */
async function recordsOf(
  files: CountryFiles,
  cell: Cell,
  signal?: AbortSignal,
) {
  const buffer = await files.read(
    "hierarchy.bin",
    { offset: numberOf(cell), size: 1n },
    signal ?? new AbortController().signal,
  );
  const view = new DataView(buffer);
  return Array.from({ length: buffer.byteLength / RECORD_BYTES }, (_, i) => [
    view.getUint8(i * RECORD_BYTES),
    childMaskOf(view, i),
    pointsOf(view, i),
    offsetOf(view, i),
    sizeOf(view, i),
  ]);
}

/** What the records of a cell should be: its own, with its points and whether it has nodes, and its children's by octant. */
function expectedRecords(
  cell: Cell,
  own: { type: number; mask: number; points: number; hasNodes: boolean },
  children: [octant: number, points: number][],
) {
  return [
    [own.type, own.mask, own.points, numberOf(cell), own.hasNodes ? 1n : 0n],
    ...children.map(([octant, points]) => [
      2,
      0,
      points,
      numberOf(childOf(cell, octant)),
      1n,
    ]),
  ];
}

describe("the records of a cell", () => {
  afterEach(() => vi.unstubAllGlobals());
  const opened = async () => {
    serveIndexes(groundPage());
    return CountryFiles.open("list.json", 1);
  };

  it("are those of a leaf with no points and no nodes for a cell where no file is", async () => {
    const cell = { level: 7, x: 0, y: 0, z: 0 };
    expect(await recordsOf(await opened(), cell)).toEqual(
      expectedRecords(
        cell,
        { type: 1, mask: 0, points: 0, hasNodes: false },
        [],
      ),
    );
  });

  it("are those of a leaf with the points of its nodes for a cell whose files have no nodes below", async () => {
    const cell = { level: 10, x: 432, y: 600, z: 0 };
    expect(await recordsOf(await opened(), cell)).toEqual(
      expectedRecords(
        cell,
        { type: 1, mask: 0, points: 40_000, hasNodes: true },
        [],
      ),
    );
  });

  it("have a child with the points of a node, for each octant below that has nodes in the index", async () => {
    const cell = { level: 9, x: 216, y: 300, z: 0 };
    expect(await recordsOf(await opened(), cell)).toEqual(
      expectedRecords(
        cell,
        { type: 0, mask: 0b01010101, points: 40_000, hasNodes: true },
        [
          [0, 40_000],
          [2, 40_000],
          [4, 40_000],
          [6, 40_000],
        ],
      ),
    );
  });

  it("add up the points of a cell's nodes by the share of each node that is in its box", async () => {
    const cell = { level: 7, x: 54, y: 75, z: 0 };
    expect(await recordsOf(await opened(), cell)).toEqual(
      expectedRecords(
        cell,
        { type: 0, mask: 0b01010101, points: 56_000, hasNodes: true },
        [
          [0, 48_000],
          [2, 48_000],
          [4, 40_000],
          [6, 40_000],
        ],
      ),
    );
  });

  it("are those of the files for a cell of the level where the files begin", async () => {
    const cell = { level: 6, x: 27, y: 37, z: 0 };
    expect(await recordsOf(await opened(), cell)).toEqual(
      expectedRecords(
        cell,
        { type: 0, mask: 0b01010101, points: 48_000, hasNodes: true },
        [
          [0, 56_000],
          [2, 56_000],
          [4, 40_000],
          [6, 40_000],
        ],
      ),
    );
  });

  it("are those of the overview for a cell above the files, whose children lead on to the files", async () => {
    const cell = { level: 3, x: 1, y: 3, z: 0 };
    expect(await recordsOf(await opened(), cell)).toEqual(
      expectedRecords(
        cell,
        { type: 0, mask: 0b01010001, points: 48_974, hasNodes: true },
        [
          [0, 30_745],
          [4, 67_203],
          [6, 67_203],
        ],
      ),
    );
  });

  it("have no points for a child above the files where the overview has nothing, and a usual number for one where files begin", async () => {
    const cell = { level: 5, x: 20, y: 5, z: 0 };
    expect(await recordsOf(await opened(), cell)).toEqual(
      expectedRecords(
        cell,
        { type: 0, mask: 0b101, points: 0, hasNodes: false },
        [
          [0, 0],
          [2, 40_000],
        ],
      ),
    );
  });

  it("are not made for a cell once the reading is given up", async () => {
    const stop = new AbortController();
    stop.abort(new Error("given up"));
    await expect(
      recordsOf(
        await opened(),
        { level: 9, x: 216, y: 300, z: 0 },
        stop.signal,
      ),
    ).rejects.toThrow("given up");
  });
});

describe("the frame of a file", () => {
  const frame: Frame = {
    start: [0, 0, 0],
    step: [1, 1, 1],
    numbers: Float64Array.from([0.5, 0.25, 2, 10, 20, 30, 0, 0]),
  };

  it("is the viewer's own for a file in thousandths of a metre from 0", () => {
    expect(
      frameIn(frame, { units: [1000, 1000, 1000], offset: [0, 0, 0] }),
    ).toBe(frame);
  });

  it("is scaled to the file's units, and moved by its offset, for a file with other units", () => {
    expect(
      frameIn(frame, { units: [100, 1000, 1000], offset: [2, 0, 0] }).numbers,
    ).toEqual(Float64Array.from([5, 0.25, 2, 1010, 20, 30, 0, 0]));
  });

  it("is moved by the offset for a file in thousandths of a metre that begins elsewhere", () => {
    expect(
      frameIn(frame, { units: [1000, 1000, 1000], offset: [0, 0, 7] }).numbers,
    ).toEqual(Float64Array.from([0.5, 0.25, 2, 10, 20, 14_030, 0, 0]));
  });

  it("is scaled for a file with other units on one axis and its offset at 0", () => {
    expect(
      frameIn(frame, { units: [1000, 1000, 100], offset: [0, 0, 0] }).numbers,
    ).toEqual(Float64Array.from([0.5, 0.25, 20, 10, 20, 30, 0, 0]));
  });

  it("leaves the frame it was given as it was", () => {
    frameIn(frame, { units: [100, 100, 100], offset: [1, 1, 1] });
    expect(frame.numbers).toEqual(
      Float64Array.from([0.5, 0.25, 2, 10, 20, 30, 0, 0]),
    );
  });
});

describe("the points of a cell, asked of the workers", () => {
  afterEach(() => vi.unstubAllGlobals());
  const frame = {
    start: [0, 0, 0],
    step: [1, 1, 1],
    numbers: new Float64Array(16),
  } as const;

  /** A country whose workers keep what they are sent, and answer when told to. */
  async function started(cell: Cell, signal = new AbortController().signal) {
    serveIndexes(groundPage());
    const posted: { id: number; shared: boolean }[] = [];
    const workers: {
      onmessage: ((event: { data: unknown }) => void) | null;
    }[] = [];
    vi.stubGlobal(
      "Worker",
      class {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        constructor() {
          workers.push(this);
        }
        postMessage(message: unknown) {
          if (typeof message === "object" && message && "node" in message)
            posted.push(message as unknown as { id: number; shared: boolean });
        }
        terminate() {}
      },
    );
    const files = await CountryFiles.open("list.json", 1);
    const hasCome = vi.fn();
    const pieces = files.points(
      { offset: numberOf(cell), size: 1n },
      frame,
      false,
      signal,
      hasCome,
    );
    return {
      pieces,
      posted,
      hasCome,
      answer: (data: unknown) => workers[0]!.onmessage!({ data }),
    };
  }

  it("have come at once, and are none, for a cell where no file is", async () => {
    const { pieces, hasCome } = await started({ level: 7, x: 0, y: 0, z: 0 });
    expect(await pieces).toEqual([]);
    expect(hasCome).toHaveBeenCalledTimes(1);
  });

  it("are not asked for once the reading is given up", async () => {
    const stop = new AbortController();
    stop.abort(new Error("given up"));
    const { pieces } = await started(
      { level: 7, x: 0, y: 0, z: 0 },
      stop.signal,
    );
    expect(await pieces.catch((error: unknown) => error)).toMatchObject({
      message: "given up",
    });
  });

  it("are asked as shared for the nodes that stretch beyond the cell", async () => {
    const { posted, answer, pieces } = await started({
      level: 7,
      x: 54,
      y: 75,
      z: 0,
    });
    await vi.waitFor(() => expect(posted.length).toBeGreaterThan(1));
    expect(posted.map(({ shared }) => shared)).toEqual([true, true]);
    for (const { id } of posted) answer({ id, packed: { points: 0 } });
    await pieces;
  });

  it("are those of the nodes that have points, and not of those that have none", async () => {
    const { posted, answer, pieces } = await started({
      level: 7,
      x: 54,
      y: 75,
      z: 0,
    });
    await vi.waitFor(() => expect(posted.length).toBeGreaterThan(1));
    posted.forEach(({ id }, i) =>
      answer({ id, packed: { points: i === 0 ? 3 : 0 } }),
    );
    expect(await pieces).toEqual([{ points: 3 }]);
  });
});

describe("the indexes a country keeps", () => {
  afterEach(() => vi.unstubAllGlobals());
  const FIRST: Cell = { level: 9, x: 216, y: 300, z: 0 };
  /** A country that counts the pages of indexes that are asked for. */
  async function counted() {
    serveIndexes(groundPage());
    const served = globalThis.fetch;
    let pages = 0;
    vi.stubGlobal("fetch", (address: string, init?: RequestInit) => {
      if (address !== "list.json") pages++;
      return served(address, init);
    });
    return {
      files: await CountryFiles.open("list.json", 1),
      pages: () => pages,
    };
  }

  it("are not read again for a cell whose files were looked into a moment ago", async () => {
    const { files, pages } = await counted();
    await recordsOf(files, FIRST);
    const before = pages();
    await recordsOf(files, FIRST);
    expect([before > 0, pages() - before]).toEqual([true, 0]);
  });

  it("are read again for a cell once the indexes of more than 64 other files were looked into", async () => {
    const { files, pages } = await counted();
    await recordsOf(files, FIRST);
    for (const cell of cells(6, [60_000, 260_000], [400_000, 560_000]))
      await recordsOf(files, cell);
    const before = pages();
    await recordsOf(files, FIRST);
    expect(pages() - before).toBeGreaterThan(0);
  });

  it("are not read again for the overview, however many other files were looked into since", async () => {
    const { files, pages } = await counted();
    const above: Cell = { level: 3, x: 1, y: 3, z: 0 };
    await recordsOf(files, above);
    for (const cell of cells(6, [60_000, 260_000], [400_000, 560_000]))
      await recordsOf(files, cell);
    const before = pages();
    await recordsOf(files, above);
    expect(pages() - before).toBe(0);
  });
});

describe("a country's description", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is that of an octree of the country's cube, with the extent of its files' points in the position", async () => {
    serveIndexes(groundPage());
    const files = await CountryFiles.open("list.json", 1);
    const attribute = (
      name: string,
      type: string,
      size: number,
      max: number,
    ) => ({
      name,
      type,
      size,
      numElements: 1,
      elementSize: size,
      description: "",
      min: [0],
      max: [max],
      scale: [1],
      offset: [0],
    });
    expect(await (await files.metadata()).json()).toEqual({
      version: "2.0",
      name: "The Netherlands",
      description: "",
      projection: "",
      encoding: "DEFAULT",
      points: 947_364_043_509,
      hierarchy: { firstChunkSize: 1, stepSize: 1, depth: 14 },
      offset: [0, 0, 0],
      scale: [0.001, 0.001, 0.001],
      spacing: 400_000 / 147,
      boundingBox: {
        min: [-50_000, 250_000, -20],
        max: [350_000, 650_000, 399_980],
      },
      attributes: [
        {
          name: "position",
          type: "int32",
          size: 12,
          numElements: 3,
          elementSize: 4,
          description: "",
          min: [13_560.417000000001, 306_841.264, -20],
          max: [278_026.037, 615_445.8759999999, 330],
          scale: [1],
          offset: [0],
        },
        attribute("intensity", "uint16", 2, 65_535),
        attribute("return number", "uint8", 1, 15),
        attribute("number of returns", "uint8", 1, 15),
        attribute("classification", "uint8", 1, 255),
      ],
    });
  });
});

describe("the records of a cell, where the index has little", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("are those of a leaf with no nodes for a cell whose files have no node so deep in their index", async () => {
    serveIndexes(groundPage());
    const files = await CountryFiles.open("list.json", 1);
    const cell = { level: 12, x: 1728, y: 2400, z: 0 };
    expect(await recordsOf(files, cell)).toEqual(
      expectedRecords(
        cell,
        { type: 1, mask: 0, points: 0, hasNodes: false },
        [],
      ),
    );
  });

  it("are those of a cell with no nodes, whose children have no points, when the nodes of the index have none", async () => {
    const empty = new Uint8Array(groundPage());
    for (let at = 0; at < empty.length; at += 32)
      new DataView(empty.buffer).setInt32(at + 28, 0, true);
    serveIndexes(empty.buffer);
    const files = await CountryFiles.open("list.json", 1);
    const cell = { level: 9, x: 216, y: 300, z: 0 };
    expect(await recordsOf(files, cell)).toEqual(
      expectedRecords(
        cell,
        { type: 0, mask: 0b01010101, points: 0, hasNodes: false },
        [
          [0, 0],
          [2, 0],
          [4, 0],
          [6, 0],
        ],
      ),
    );
  });
});
