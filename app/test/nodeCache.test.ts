import { beforeEach, describe, expect, it, vi } from "vitest";
import { NodeCache, type Stored } from "../src/country/nodeCache.js";

const FILE = "https://x.example/file";
let stores: Map<string, Map<string, ArrayBuffer>>;
const later = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  stores = new Map();
  vi.stubGlobal("caches", {
    open: async (name: string) => {
      await later();
      const store = stores.get(name) ?? new Map<string, ArrayBuffer>();
      stores.set(name, store);
      return {
        keys: async () => [...store.keys()].map((url) => ({ url })),
        match: async (url: string) =>
          store.has(url) ? new Response(store.get(url)) : undefined,
        put: async (url: string, answer: Response) => {
          store.set(url, await answer.arrayBuffer());
        },
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => {
      await later();
      return stores.delete(name);
    },
  });
});

const node = (i: number): Stored => ({
  form: i % 4 === 0 ? "laz" : "points",
  bytes: new Uint8Array(100).fill(i),
});
const bytesKept = () =>
  [...stores.values()]
    .flatMap((store) => [...store.values()])
    .reduce((sum, { byteLength }) => sum + byteLength, 0);

describe("NodeCache", () => {
  /** Sixty nodes of 100 bytes written three at a time into a cache of 1000. */
  const sixtyWritten = async () => {
    const cache = (await NodeCache.open("0 of 1", 1000))!;
    for (let i = 0; i < 60; i += 3)
      await Promise.all(
        [i, i + 1, i + 2].map((n) => cache.write(FILE, n, node(n))),
      );
    return cache;
  };
  const LATEST = Array.from({ length: 10 }, (_, i) => 50 + i);

  it("keeps no more than twice its limit, one limit in each half", async () => {
    await sixtyWritten();
    expect(bytesKept()).toBeLessThanOrEqual(2000);
  });

  it("keeps the latest nodes, also of those that come at the same time", async () => {
    const cache = await sixtyWritten();
    expect(await Promise.all(LATEST.map((i) => cache.read(FILE, i)))).toEqual(
      LATEST.map(node),
    );
  });

  it("forgets the first nodes", async () => {
    const cache = await sixtyWritten();
    expect(await cache.read(FILE, 0)).toBeNull();
  });

  it("finds the latest nodes again when it is opened anew", async () => {
    await sixtyWritten();
    const again = (await NodeCache.open("0 of 1", 1000))!;
    expect(await Promise.all(LATEST.map((i) => again.read(FILE, i)))).toEqual(
      LATEST.map(node),
    );
  });

  it.each([
    ["laz", "points"],
    ["points", "laz"],
  ] as const)(
    "finds the decoded points of a node written as %s and then as %s, in whichever half they are",
    async (first, second) => {
      const cache = (await NodeCache.open("0 of 1", 250))!;
      await cache.write(FILE, 7, { form: first, bytes: new Uint8Array(100) });
      await cache.write(FILE, 8, node(8));
      await cache.write(FILE, 7, { form: second, bytes: new Uint8Array(90) });
      expect(
        (await (await NodeCache.open("0 of 1", 250))!.read(FILE, 7))?.form,
      ).toBe("points");
    },
  );

  it("leaves nothing of older versions, nor of another number of workers", async () => {
    for (const old of [
      "nodes 0 of 1 0",
      "nodes 2 of 1 0",
      "nodes 0 of 4 1",
      "nodes v2 3 of 4 0",
      "something else",
    ])
      stores.set(old, new Map([["x", new ArrayBuffer(5)]]));
    await NodeCache.open("0 of 1", 250);
    expect([...stores.keys()].sort()).toEqual([
      "nodes v2 0 of 1 0",
      "nodes v2 0 of 1 1",
      "something else",
    ]);
  });

  /** Writes nodes of 100 bytes one after the other. */
  const written = async (cache: NodeCache, numbers: number[]) => {
    for (const n of numbers) await cache.write(FILE, n, node(n));
  };
  const found = async (cache: NodeCache, numbers: number[]) =>
    Promise.all(numbers.map((n) => cache.read(FILE, n)));

  it("leaves the halves of the other workers of the same number, and takes away those of another number", async () => {
    for (const other of ["nodes v2 3 of 4 0", "nodes v2 3 of 14 0"])
      stores.set(other, new Map([["x", new ArrayBuffer(5)]]));
    await NodeCache.open("10 of 4", 250);
    expect([...stores.keys()].sort()).toEqual([
      "nodes v2 10 of 4 0",
      "nodes v2 10 of 4 1",
      "nodes v2 3 of 4 0",
    ]);
  });

  it("goes on in the half that has room when it is opened anew with both halves in use", async () => {
    const first = (await NodeCache.open("0 of 1", 250))!;
    await written(first, [1, 2, 3]);
    const again = (await NodeCache.open("0 of 1", 250))!;
    await written(again, [5]);
    expect(await found(again, [1, 2, 3, 5])).toEqual([1, 2, 3, 5].map(node));
  });

  it("goes on in the other half when it is opened anew with only one half in use", async () => {
    const first = (await NodeCache.open("0 of 1", 250))!;
    await written(first, [1]);
    const again = (await NodeCache.open("0 of 1", 250))!;
    await written(again, [2, 3, 5]);
    expect(await found(again, [1, 2, 3, 5])).toEqual([1, 2, 3, 5].map(node));
  });

  it("goes on in the first half when it is opened anew with the second one the fuller", async () => {
    const first = (await NodeCache.open("0 of 1", 250))!;
    await written(first, [1, 2, 3, 5, 6]);
    const again = (await NodeCache.open("0 of 1", 250))!;
    await written(again, [7]);
    expect(await found(again, [3, 5, 6, 7])).toEqual([3, 5, 6, 7].map(node));
  });

  it("keeps a node when it fills its half to the limit exactly, and the half before it", async () => {
    const cache = (await NodeCache.open("0 of 1", 200))!;
    await written(cache, [1, 2, 3, 5]);
    expect(await found(cache, [1, 2, 3, 5])).toEqual([1, 2, 3, 5].map(node));
  });

  it("does not find a node that was taken out of the browser's storage", async () => {
    const cache = (await NodeCache.open("0 of 1", 250))!;
    await written(cache, [1]);
    stores.get("nodes v2 0 of 1 0")!.clear();
    expect(await cache.read(FILE, 1)).toBeNull();
  });

  it("does not find a node whose bytes are not as many as its name says", async () => {
    stores.set(
      "nodes v2 0 of 1 0",
      new Map([[`${FILE}?node=7&bytes=100&form=laz`, new ArrayBuffer(90)]]),
    );
    const cache = (await NodeCache.open("0 of 1", 250))!;
    expect(await cache.read(FILE, 7)).toBeNull();
  });

  it("finds the later bytes of a node written twice as points", async () => {
    const cache = (await NodeCache.open("0 of 1", 250))!;
    await cache.write(FILE, 7, { form: "points", bytes: new Uint8Array(100) });
    await cache.write(FILE, 7, { form: "points", bytes: new Uint8Array(90) });
    expect(await cache.read(FILE, 7)).toEqual({
      form: "points",
      bytes: new Uint8Array(90),
    });
  });
});
