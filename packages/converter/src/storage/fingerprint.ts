const MiB = 1024 * 1024;
/** Files up to this size are hashed whole; larger ones are sampled. */
const FULL_HASH_MAX_BYTES = 64 * MiB;
const SAMPLE_BYTES = MiB;
const INNER_SAMPLES = 16;

/**
 * Identifies a source file in bounded memory and time: SHA-256 over its size
 * and, above 64 MiB, the first MiB (LAS header and VLRs), 16 evenly spaced
 * slices of 1 MiB and the last MiB. Smaller files are hashed whole.
 *
 * The name and the date are left out on purpose: a File built from a fetch is
 * dated now, so every reload would convert it again. The price: an edit that
 * keeps the size of a large file and touches only bytes between the samples
 * goes unnoticed.
 */
export async function fingerprint(file: Blob): Promise<string> {
  const prefix = new TextEncoder().encode(
    `potree-converter-web|1|${file.size}|`,
  );
  const ranges = sampleRanges(file.size);
  const total = ranges.reduce(
    (sum, [start, end]) => sum + (end - start),
    prefix.length,
  );
  const hashed = new Uint8Array(total);
  hashed.set(prefix, 0);
  let at = prefix.length;
  for (const [start, end] of ranges) {
    hashed.set(new Uint8Array(await file.slice(start, end).arrayBuffer()), at);
    at += end - start;
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", hashed));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/** Byte ranges [start, end) that the fingerprint reads, ascending. */
export function sampleRanges(
  size: number,
): readonly (readonly [number, number])[] {
  if (size <= FULL_HASH_MAX_BYTES) return [[0, size]];
  const inner = Array.from({ length: INNER_SAMPLES }, (_, i) => {
    const start = Math.floor(
      ((size - SAMPLE_BYTES) * (i + 1)) / (INNER_SAMPLES + 1),
    );
    return [start, start + SAMPLE_BYTES] as const;
  });
  return [
    [0, SAMPLE_BYTES] as const,
    ...inner,
    [size - SAMPLE_BYTES, size] as const,
  ];
}
