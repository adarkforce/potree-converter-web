import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fingerprint, sampleRanges } from "../src/storage/fingerprint.js";

const MiB = 1024 * 1024;

const file = (text: string, name: string, lastModified: number) =>
  new File([text], name, { lastModified });

describe("fingerprint", () => {
  it("is a SHA-256 in hexadecimal", async () => {
    expect(await fingerprint(file("points", "a.las", 1))).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it("is the SHA-256 of its version, the size and the bytes of a small file", async () => {
    const expected = createHash("sha256")
      .update("potree-converter-web|1|6|points")
      .digest("hex");
    expect(await fingerprint(file("points", "a.las", 1))).toBe(expected);
  });

  it("hashes only the samples of a file above 64 MiB, after its size", async () => {
    const size = 69 * MiB;
    // Each 4 KiB block has its own byte, repeating only every 251 blocks: no two samples are the same.
    const bytes = new Uint8Array(size);
    for (let at = 0; at < size; at += 4096)
      bytes.fill(((at / 4096) * 7) % 251, at, at + 4096);
    const hash = createHash("sha256").update(`potree-converter-web|1|${size}|`);
    for (const [start, end] of sampleRanges(size))
      hash.update(bytes.subarray(start, end));
    expect(await fingerprint(new Blob([bytes]))).toBe(hash.digest("hex"));
  });

  it("is the same for the same bytes under another name and date", async () => {
    expect(await fingerprint(file("points", "b.las", 2))).toBe(
      await fingerprint(file("points", "a.las", 1)),
    );
  });

  it("changes when one byte changes", async () => {
    expect(await fingerprint(file("Points", "a.las", 1))).not.toBe(
      await fingerprint(file("points", "a.las", 1)),
    );
  });
});

describe("sampleRanges", () => {
  it("reads a file of 64 MiB whole", () => {
    expect(sampleRanges(64 * MiB)).toEqual([[0, 64 * MiB]]);
  });

  it("reads a file of 69 MiB at every fourth MiB between its first and its last", () => {
    const inner = Array.from({ length: 16 }, (_, i) => [
      4 * (i + 1) * MiB,
      (4 * (i + 1) + 1) * MiB,
    ]);
    expect(sampleRanges(69 * MiB)).toEqual([
      [0, MiB],
      ...inner,
      [68 * MiB, 69 * MiB],
    ]);
  });

  it.each([64 * MiB + 1, 3 * 1024 ** 3 + 17, 40 * 1024 ** 3])(
    "reads a file of %i bytes in 18 ordered samples of 1 MiB that never overlap, from the first MiB to the last",
    (size) => {
      const ranges = sampleRanges(size);
      expect(ranges).toHaveLength(18);
      expect(ranges[0]).toEqual([0, MiB]);
      expect(ranges.at(-1)).toEqual([size - MiB, size]);
      for (const [start, end] of ranges) expect(end - start).toBe(MiB);
      ranges
        .slice(1)
        .forEach(([start], i) =>
          expect(start).toBeGreaterThanOrEqual(ranges[i]![1]),
        );
    },
  );
});
