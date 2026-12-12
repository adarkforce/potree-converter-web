import { afterEach, describe, expect, it, vi } from "vitest";
import {
  piecesOf,
  readInPieces,
  rotated,
  readPart,
  STALL_MS,
} from "../src/net/readPart.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("piecesOf", () => {
  it.each([300, 1])(
    "leaves a part of %s bytes whole, with pieces of 256",
    (size) => {
      expect(piecesOf({ offset: 10, size }, 256)).toEqual([
        { offset: 10, size },
      ]);
    },
  );

  it.each([512, 1000, 1023, 4097, 1_053_755])(
    "cuts a part of %s bytes into nearly equal pieces of about 256 that cover it once, in order",
    (size) => {
      const pieces = piecesOf({ offset: 6_217_717_377, size }, 256);
      expect(pieces.length).toBe(Math.round(size / 256));
      let at = 6_217_717_377;
      for (const piece of pieces) {
        expect(piece.offset).toBe(at);
        expect(piece.size).toBeGreaterThan(0);
        expect(piece.size).toBeLessThanOrEqual(Math.ceil(size / pieces.length));
        at += piece.size;
      }
      expect(at).toBe(6_217_717_377 + size);
    },
  );
});

describe("piecesOf, by default", () => {
  it("cuts a part of a mebibyte into four pieces of a quarter of one", () => {
    expect(piecesOf({ offset: 10, size: 1_048_576 })).toEqual([
      { offset: 10, size: 262_144 },
      { offset: 262_154, size: 262_144 },
      { offset: 524_298, size: 262_144 },
      { offset: 786_442, size: 262_144 },
    ]);
  });
});

describe("readInPieces", () => {
  const file = Uint8Array.from({ length: 3000 }, (_, i) => (i * 7) % 251);
  const serve = (
    asked: { range: string; address: string }[],
    failAt?: number,
  ) =>
    vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
      const range = (init.headers as Record<string, string>).Range!;
      asked.push({ range, address });
      const [from, to] = range.slice(6).split("-").map(Number) as [
        number,
        number,
      ];
      if (from === failAt) return new Response(null, { status: 403 });
      return new Response(
        Uint8Array.from(
          { length: to + 1 - from },
          (_, k) => ((from + k) * 7) % 251,
        ),
        { status: 206 },
      );
    });

  it("puts the pieces together in their places, each from the name its place leads to", async () => {
    const asked: { range: string; address: string }[] = [];
    serve(asked);
    const sizes: number[] = [];
    const bytes = await readInPieces(
      ["https://a.test/f", "https://b.test/f", "https://c.test/f"],
      { offset: 100, size: 2_800 },
      new AbortController().signal,
      (size) => sizes.push(size),
      256,
    );
    expect(bytes).toEqual(file.slice(100, 2_900));
    expect(sizes.length).toBe(11);
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(2_800);
    expect(asked.map(({ range }) => range)).toEqual(
      piecesOf({ offset: 100, size: 2_800 }, 256).map(
        ({ offset, size }) => `bytes=${offset}-${offset + size - 1}`,
      ),
    );
  });

  it("asks each piece of the first names round from the one the part leads to", async () => {
    const asked: { range: string; address: string }[] = [];
    serve(asked);
    const names = [
      "https://a.test/f",
      "https://b.test/f",
      "https://c.test/f",
      "https://d.test/f",
      "https://e.test/f",
      "https://f.test/f",
    ];
    const place = { offset: 4 * 65_536 + 100, size: 2_000 };
    await readInPieces(
      names,
      place,
      new AbortController().signal,
      () => {},
      512,
    );
    const start = names.indexOf(rotated(names, place.offset)[0]!);
    const byRange = new Map(
      asked.map(({ range, address }) => [range, address]),
    );
    piecesOf(place, 512).forEach(({ offset, size }, i) => {
      expect(byRange.get(`bytes=${offset}-${offset + size - 1}`)).toBe(
        names[(start + i) % names.length],
      );
    });
  });

  /** A piece that never comes: its fetch only fails, once it is aborted. */
  const hang = (hung: AbortSignal[], init: RequestInit) => {
    hung.push(init.signal!);
    return new Promise<Response>((_, reject) =>
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
    );
  };

  it("gives up the other pieces when one fails", async () => {
    const hung: AbortSignal[] = [];
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => {
      const range = (init.headers as Record<string, string>).Range!;
      if (range.startsWith("bytes=100-"))
        return Promise.resolve(new Response(null, { status: 403 }));
      return hang(hung, init);
    });
    await expect(
      readInPieces(
        ["https://a.test/f"],
        { offset: 100, size: 2_000 },
        new AbortController().signal,
        () => {},
        256,
      ),
    ).rejects.toThrow("403");
    expect(hung.map(({ aborted }) => aborted)).toEqual(new Array(7).fill(true));
  });

  it("gives up all the pieces when the caller does", async () => {
    const hung: AbortSignal[] = [];
    const caller = new AbortController();
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => hang(hung, init));
    const reading = readInPieces(
      ["https://a.test/f"],
      { offset: 100, size: 2_000 },
      caller.signal,
      () => {},
      256,
    );
    caller.abort(new Error("given up"));
    await expect(reading).rejects.toThrow("given up");
    expect(hung.map(({ aborted }) => aborted)).toEqual(new Array(8).fill(true));
  });

  it("asks a part that is not cut from the first name as it was given, wherever the part leads to", async () => {
    const asked: { range: string; address: string }[] = [];
    serve(asked);
    await readInPieces(
      ["https://a.test/f", "https://b.test/f"],
      { offset: 65_536, size: 100 },
      new AbortController().signal,
      () => {},
      256,
    );
    expect(asked.map(({ address }) => address)).toEqual(["https://a.test/f"]);
  });

  it("says the size of a part that is not cut when it is here", async () => {
    serve([]);
    const sizes: number[] = [];
    await readInPieces(
      ["https://a.test/f"],
      { offset: 100, size: 200 },
      new AbortController().signal,
      (size) => sizes.push(size),
      256,
    );
    expect(sizes).toEqual([200]);
  });

  it("fails when a server refuses a piece", async () => {
    serve([], 100);
    await expect(
      readInPieces(
        ["https://a.test/f"],
        { offset: 100, size: 2_000 },
        new AbortController().signal,
        () => {},
        256,
      ),
    ).rejects.toThrow("403");
  });
});

/** A 206 answer that sends `pieces`, then, if `hangs`, nothing more until it is aborted. */
function answer(
  pieces: readonly Uint8Array[],
  hangs = false,
  signal?: AbortSignal,
): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(piece);
      if (!hangs) controller.close();
      else
        signal?.addEventListener("abort", () =>
          controller.error(signal.reason),
        );
    },
  });
  return new Response(body, { status: 206 });
}

describe("rotated", () => {
  it("starts parts that are far apart at different names, and keeps them all", () => {
    const names = ["a", "b", "c"];
    expect(rotated(names, 0)).toEqual(["a", "b", "c"]);
    expect(rotated(names, 65_536)).toEqual(["b", "c", "a"]);
    expect(rotated(names, 2 * 65_536 + 5)).toEqual(["c", "a", "b"]);
  });
});

describe("readPart", () => {
  it("asks the next name when the first stops sending in the middle of a body", async () => {
    vi.useFakeTimers();
    const asked: string[] = [];
    vi.stubGlobal("fetch", (address: string, { signal }: RequestInit) => {
      asked.push(new URL(address).host);
      return Promise.resolve(
        address.includes("stalls")
          ? answer([new Uint8Array([9])], true, signal!)
          : answer([new Uint8Array([1, 2])]),
      );
    });
    const reading = readPart(["https://stalls.test/f", "https://fine.test/f"], {
      offset: 0,
      size: 2,
    });
    await vi.advanceTimersByTimeAsync(STALL_MS * 2);
    expect([...new Uint8Array(await reading)]).toEqual([1, 2]);
    expect(asked).toEqual(["stalls.test", "fine.test"]);
  });

  it("gives up a stalled body on the last name too, so that the part can be asked again", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (_: string, { signal }: RequestInit) =>
      Promise.resolve(answer([new Uint8Array([9])], true, signal!)),
    );
    const reading = readPart(["https://only.test/f"], { offset: 0, size: 2 });
    const failed = expect(reading).rejects.toThrow("stopped");
    await vi.advanceTimersByTimeAsync(STALL_MS * 2);
    await failed;
  });

  it("does not put last a name that is slow to one request while it answers others", async () => {
    vi.useFakeTimers();
    const asked: string[] = [];
    let held = true;
    vi.stubGlobal("fetch", (address: string, { signal }: RequestInit) => {
      const host = new URL(address).host;
      asked.push(host);
      if (host === "busy.test" && held) {
        held = false;
        return new Promise((_, reject) =>
          signal!.addEventListener("abort", () => reject(signal!.reason)),
        );
      }
      return Promise.resolve(answer([new Uint8Array([1])]));
    });
    const names = ["https://busy.test/f", "https://other.test/f"];
    const queued = readPart(names, { offset: 0, size: 1 });
    await vi.advanceTimersByTimeAsync(1);
    await readPart(names, { offset: 0, size: 1 }); // busy.test answers this one meanwhile
    await vi.advanceTimersByTimeAsync(5_000);
    await queued;
    asked.length = 0;
    await readPart(names, { offset: 0, size: 1 });
    expect(asked).toEqual(["busy.test"]);
  });

  it("does not put last a name whose connections are all busy with long bodies that keep coming", async () => {
    vi.useFakeTimers();
    const asked: string[] = [];
    let busy = 0;
    vi.stubGlobal("fetch", (address: string, { signal }: RequestInit) => {
      const host = new URL(address).host;
      asked.push(host);
      if (host !== "busy.test")
        return Promise.resolve(answer([new Uint8Array([1])]));
      busy += 1;
      if (busy === 1) return Promise.resolve(trickle(6, 1_000)); // its headers came before the next request was sent
      if (busy === 2)
        return new Promise((_, reject) =>
          signal!.addEventListener("abort", () => reject(signal!.reason)),
        );
      return Promise.resolve(answer([new Uint8Array([1])]));
    });
    const names = ["https://busy.test/f", "https://other.test/f"];
    const long = readPart(names, { offset: 0, size: 6 });
    await vi.advanceTimersByTimeAsync(1);
    const queued = readPart(names, { offset: 0, size: 1 });
    await vi.advanceTimersByTimeAsync(6_000);
    await Promise.all([long, queued]);
    asked.length = 0;
    await readPart(names, { offset: 0, size: 1 });
    expect(asked).toEqual(["busy.test"]);
  });
});

/** A 206 answer that sends one byte every `ms`, `count` times. */
function trickle(count: number, ms: number): Response {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull: (controller) =>
      new Promise<void>((resolve) =>
        setTimeout(() => {
          controller.enqueue(new Uint8Array([sent]));
          sent += 1;
          if (sent === count) controller.close();
          resolve();
        }, ms),
      ),
  });
  return new Response(body, { status: 206 });
}

/** What a promise fails with, which is not nothing. */
const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "it did not fail",
    (error: unknown) => error,
  );

describe("readPart, with answers of all kinds", () => {
  const place = { offset: 0, size: 3 };
  /** Each host answers with a status, in the order asked. */
  const statuses = (byHost: Record<string, number>) =>
    vi.stubGlobal("fetch", async (address: string) => {
      const status = byHost[new URL(address).host]!;
      return status === 206
        ? new Response(new Uint8Array([1, 2, 3]), { status })
        : new Response(null, { status });
    });

  it("fails with the answer of the last name when the first one's was a refusal and the last one's was not", async () => {
    statuses({ "refuses1.test": 404, "fails1.test": 500 });
    expect(
      await failureOf(
        readPart(["https://refuses1.test/f", "https://fails1.test/f"], place),
      ),
    ).toMatchObject({ message: "The answer is 500." });
  });

  it("fails with the answer of the first name when it was not a refusal and the last one's was", async () => {
    statuses({ "fails2.test": 500, "refuses2.test": 404 });
    expect(
      await failureOf(
        readPart(["https://fails2.test/f", "https://refuses2.test/f"], place),
      ),
    ).toMatchObject({ message: "The answer is 500." });
  });

  it("fails with the last refusal when all names refuse", async () => {
    statuses({ "refuses3.test": 404, "refuses4.test": 410 });
    expect(
      await failureOf(
        readPart(["https://refuses3.test/f", "https://refuses4.test/f"], place),
      ),
    ).toMatchObject({ message: "The answer is 410." });
  });

  it("fails with the first answer that is not a refusal when later ones are not refusals either", async () => {
    statuses({ "fails3.test": 500, "fails4.test": 503 });
    expect(
      await failureOf(
        readPart(["https://fails3.test/f", "https://fails4.test/f"], place),
      ),
    ).toMatchObject({ message: "The answer is 500." });
  });

  it("asks for exactly its bytes, without the browser's credentials or its cache", async () => {
    const inits: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      inits.push(init);
      return new Response(new Uint8Array([1, 2, 3]), { status: 206 });
    });
    await readPart(["https://exact.test/f"], { offset: 10, size: 3 });
    expect(
      inits.map(({ headers, credentials, cache }) => ({
        headers,
        credentials,
        cache,
      })),
    ).toEqual([
      {
        headers: { Range: "bytes=10-12" },
        credentials: "omit",
        cache: "no-store",
      },
    ]);
  });
});

describe("readPart, with names that do not answer", () => {
  const place = { offset: 0, size: 2 };

  it("waits for the last name as long as it takes", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      (_: string, { signal }: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          setTimeout(() => resolve(answer([new Uint8Array([4, 5])])), 10_000);
          signal!.addEventListener("abort", () => reject(signal!.reason));
        }),
    );
    const reading = readPart(["https://last1.test/f"], place);
    await vi.advanceTimersByTimeAsync(10_000);
    expect([...new Uint8Array(await reading)]).toEqual([4, 5]);
  });

  /** `fetch` for names of which the one with `mute` in it never answers, and the others answer [1, 2]. */
  const oneMute = (mute: string, asked: string[]) =>
    vi.stubGlobal("fetch", (address: string, { signal }: RequestInit) => {
      asked.push(new URL(address).host);
      return address.includes(mute)
        ? new Promise((_, reject) =>
            signal!.addEventListener("abort", () => reject(signal!.reason)),
          )
        : Promise.resolve(answer([new Uint8Array([1, 2])]));
    });

  it("does not ask the next name before the first one has had four seconds", async () => {
    vi.useFakeTimers();
    const asked: string[] = [];
    oneMute("mute2", asked);
    readPart(["https://mute2.test/f", "https://fine2.test/f"], place).catch(
      () => {},
    );
    await vi.advanceTimersByTimeAsync(3_999);
    expect(asked).toEqual(["mute2.test"]);
  });

  it("asks the next name when the first one has not answered in four seconds, and reads the part from it", async () => {
    vi.useFakeTimers();
    const asked: string[] = [];
    oneMute("mute2b", asked);
    const reading = readPart(
      ["https://mute2b.test/f", "https://fine2b.test/f"],
      place,
    );
    await vi.advanceTimersByTimeAsync(4_000);
    expect({ bytes: [...new Uint8Array(await reading)], asked }).toEqual({
      bytes: [1, 2],
      asked: ["mute2b.test", "fine2b.test"],
    });
  });

  it("asks last, the next time, a name that did not answer", async () => {
    vi.useFakeTimers();
    const asked: string[] = [];
    vi.stubGlobal("fetch", (address: string, { signal }: RequestInit) => {
      asked.push(new URL(address).host);
      return address.includes("mute3")
        ? new Promise((_, reject) =>
            signal!.addEventListener("abort", () => reject(signal!.reason)),
          )
        : Promise.resolve(answer([new Uint8Array([1, 2])]));
    });
    const names = ["https://mute3.test/f", "https://fine3.test/f"];
    const first = readPart(names, place);
    await vi.advanceTimersByTimeAsync(4_000);
    await first;
    asked.length = 0;
    await readPart(names, place);
    expect(asked).toEqual(["fine3.test"]);
  });

  it("asks last, the next time, a name that could not be reached", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (address: string) => {
      asked.push(new URL(address).host);
      if (address.includes("down4")) throw new TypeError("Failed to fetch");
      return answer([new Uint8Array([1, 2])]);
    });
    const names = ["https://down4.test/f", "https://fine4.test/f"];
    await readPart(names, place);
    asked.length = 0;
    await readPart(names, place);
    expect(asked).toEqual(["fine4.test"]);
  });

  it("fails with the error of a name that could not be reached when it is the only one", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(
      await failureOf(readPart(["https://down5.test/f"], place)),
    ).toMatchObject({
      message: "Failed to fetch",
    });
  });
});

describe("readPart, with a body that comes slowly", () => {
  const place = { offset: 0, size: 6 };

  it("does not give up a body whose bytes keep coming, though it takes longer than the time to answer", async () => {
    vi.useFakeTimers();
    const asked: string[] = [];
    vi.stubGlobal("fetch", (address: string) => {
      asked.push(new URL(address).host);
      return Promise.resolve(
        address.includes("slow6")
          ? trickle(6, 1_000)
          : answer([new Uint8Array([9, 9, 9, 9, 9, 9])]),
      );
    });
    const reading = readPart(
      ["https://slow6.test/f", "https://fine6.test/f"],
      place,
    );
    await vi.advanceTimersByTimeAsync(6_000);
    expect([[...new Uint8Array(await reading)], asked]).toEqual([
      [0, 1, 2, 3, 4, 5],
      ["slow6.test"],
    ]);
  });

  it("gives up a body that sends nothing for longer than two seconds, and not before", async () => {
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(1_000);
    vi.stubGlobal("fetch", (_: string, { signal }: RequestInit) =>
      Promise.resolve(answer([new Uint8Array([9])], true, signal!)),
    );
    let outcome = "waiting";
    readPart(["https://stalls7.test/f"], place).catch(
      (error: Error) => (outcome = error.message),
    );
    await vi.advanceTimersByTimeAsync(STALL_MS);
    expect(outcome).toBe("waiting");
    await vi.advanceTimersByTimeAsync(STALL_MS / 4);
    expect(outcome).toBe("The bytes stopped coming.");
  });

  it("leaves no timer running once the part is here", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", () =>
      Promise.resolve(answer([new Uint8Array([1, 2, 3, 4, 5, 6])])),
    );
    await readPart(["https://done8.test/f", "https://other8.test/f"], place);
    expect(vi.getTimerCount()).toBe(0);
  });
});
