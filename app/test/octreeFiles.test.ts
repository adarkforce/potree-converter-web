import { afterEach, describe, expect, it, vi } from "vitest";
import { ServedFiles, UnreadableOctree } from "../src/viewer/octreeFiles.js";

const ADDRESS = "https://example.org/cloud/metadata.json";

function stubFetch(answer: () => Promise<Response>): string[] {
  const asked: string[] = [];
  vi.stubGlobal("location", { href: "https://here.example/" });
  vi.stubGlobal("fetch", (url: URL) => {
    asked.push(url.href);
    return answer();
  });
  return asked;
}

afterEach(() => vi.unstubAllGlobals());

describe("a served cloud's metadata asked for before the viewer is there", () => {
  it("is asked for once, at the prefetch, and the first metadata() takes that answer", async () => {
    const asked = stubFetch(async () => Response.json({ version: "2.0" }));
    const files = new ServedFiles(ADDRESS).prefetch();
    expect(asked).toEqual([ADDRESS]);
    expect(await (await files.metadata()).json()).toEqual({ version: "2.0" });
    expect(asked).toHaveLength(1);
  });

  it("is asked for again by a later metadata(), as reading the cloud again needs", async () => {
    const asked = stubFetch(async () => Response.json({}));
    const files = new ServedFiles(ADDRESS).prefetch();
    await files.metadata();
    await files.metadata();
    expect(asked).toHaveLength(2);
  });

  it("says why it failed, in the person's words, as a metadata() without a prefetch does", async () => {
    stubFetch(() => Promise.reject(new TypeError("Failed to fetch")));
    const early = new ServedFiles(ADDRESS).prefetch();
    await new Promise((resolve) => setTimeout(resolve, 0)); // no rejection is left unhandled in the meantime
    await expect(early.metadata()).rejects.toThrow(UnreadableOctree);
    await expect(early.metadata()).rejects.toThrow(/cannot be reached/);
  });

  it("refuses an answer of 404, as a metadata() without a prefetch does", async () => {
    stubFetch(async () => new Response("", { status: 404 }));
    await expect(
      new ServedFiles(ADDRESS).prefetch().metadata(),
    ).rejects.toThrow(/answers 404/);
  });
});

describe("where a served cloud's files are", () => {
  const folderOf = async (address: string) => {
    const asked = stubFetch(async () => Response.json({}));
    await new ServedFiles(address).metadata();
    return asked;
  };

  it.each([
    "https://example.org/cloud/metadata.json",
    "https://example.org/cloud/",
    "https://example.org/cloud",
  ])("in the folder of %s", async (address) => {
    expect(await folderOf(address)).toEqual([
      "https://example.org/cloud/metadata.json",
    ]);
  });

  it("in the folder of the page when the address is relative to it", async () => {
    expect(await folderOf("clouds/one/metadata.json")).toEqual([
      "https://here.example/clouds/one/metadata.json",
    ]);
  });
});

describe("how a served cloud's parts are asked for", () => {
  it("with the range, the signal, no credentials and not through the cache", async () => {
    const inits: (RequestInit | undefined)[] = [];
    vi.stubGlobal("location", { href: "https://here.example/" });
    vi.stubGlobal("fetch", async (_: URL, init?: RequestInit) => {
      inits.push(init);
      return new Response(new Uint8Array(8), {
        status: 206,
        headers: { "content-range": "bytes 16-23/100" },
      });
    });
    const signal = new AbortController().signal;
    const files = new ServedFiles(ADDRESS);
    const bytes = await files.read(
      "octree.bin",
      { offset: 16n, size: 8n },
      signal,
    );
    expect([bytes.byteLength, files.bytesRead]).toEqual([8, 8]);
    expect(inits).toEqual([
      {
        headers: { Range: "bytes=16-23" },
        signal,
        credentials: "omit",
        cache: "no-store",
      },
    ]);
  });

  it("with no range or signal for metadata.json, and no credentials", async () => {
    const inits: (RequestInit | undefined)[] = [];
    vi.stubGlobal("location", { href: "https://here.example/" });
    vi.stubGlobal("fetch", async (_: URL, init?: RequestInit) => {
      inits.push(init);
      return Response.json({});
    });
    await new ServedFiles(ADDRESS).metadata();
    expect(inits).toEqual([{ credentials: "omit", cache: "no-store" }]);
  });
});

describe("what a served cloud does with answers that are not parts", () => {
  const place = { offset: 16n, size: 8n };
  const signal = new AbortController().signal;
  const part = () =>
    new Response(new Uint8Array(8), {
      status: 206,
      headers: { "content-range": "bytes 16-23/100" },
    });

  it("refuses a server that sends whole files, and does not download them", async () => {
    const cancel = vi.fn();
    stubFetch(
      async () =>
        new Response(
          new ReadableStream({
            cancel,
            start: (c) => c.enqueue(new Uint8Array(8)),
          }),
          { status: 200 },
        ),
    );
    await expect(
      new ServedFiles(ADDRESS).read("octree.bin", place, signal),
    ).rejects.toThrow(/only sends whole files/);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("refuses a file that the server will not give at all, when none of it has come", async () => {
    stubFetch(async () => new Response("", { status: 403 }));
    await expect(
      new ServedFiles(ADDRESS).read("octree.bin", place, signal),
    ).rejects.toThrow(UnreadableOctree);
  });

  it("does not stop for a refusal of a file that has come before", async () => {
    let answers = 0;
    stubFetch(async () =>
      answers++ === 0 ? part() : new Response("", { status: 403 }),
    );
    const files = new ServedFiles(ADDRESS);
    await files.read("octree.bin", place, signal);
    await expect(files.read("octree.bin", place, signal)).rejects.not.toThrow(
      UnreadableOctree,
    );
  });

  it("stops for a refusal of a file whose neighbour has come", async () => {
    let answers = 0;
    stubFetch(async () =>
      answers++ === 0 ? part() : new Response("", { status: 403 }),
    );
    const files = new ServedFiles(ADDRESS);
    await files.read("octree.bin", place, signal);
    await expect(files.read("hierarchy.bin", place, signal)).rejects.toThrow(
      UnreadableOctree,
    );
  });

  it("keeps what made the cloud unreachable, as the cause", async () => {
    const failure = new TypeError("Failed to fetch");
    stubFetch(() => Promise.reject(failure));
    const error = await new ServedFiles(ADDRESS)
      .metadata()
      .catch((e: unknown) => e);
    expect((error as Error).cause).toBe(failure);
  });
});
