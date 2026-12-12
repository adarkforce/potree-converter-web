import type { LasHeader } from "../las/lasHeader.js";
import type { OctreeEncoding } from "../worker/messages.js";

/**
 * The octree and what is left of the temporary chunks, at their largest:
 * measured 1.9 times the LAZ file for a billion points. Octrees of real scans
 * take 1.6 to 1.9 times the LAZ file, and 0.3 to 0.4 times plain records. An
 * octree that is not compressed is as large as plain records.
 */
export function storageNeeded(
  {
    compressed,
    points,
    recordLength,
  }: Pick<LasHeader, "compressed" | "points" | "recordLength">,
  fileBytes: number,
  encoding: OctreeEncoding,
): number {
  if (encoding === "none") return 1.4 * points * recordLength;
  return compressed ? 2 * fileBytes : 0.4 * points * recordLength;
}

/**
 * Chrome never reports more than 10 GiB free, whatever the disk has (since 133,
 * so that pages cannot tell a private window), and enforces its real quota only
 * on writing. From there up the figure says nothing: the conversion goes ahead,
 * and a disk that does fill up stops it with the converter's own message.
 */
const REPORTED_FREE_CEILING = 10 * 1024 ** 3;

/** A cloud that does not fit in the browser's storage: what it needs and what is free, in bytes. */
export type StorageShortage = {
  readonly neededBytes: number;
  readonly freeBytes: number;
};

/** What is missing to store a cloud of `needed` bytes, or null when it fits, or may. */
export function storageShortage(
  needed: number,
  { quota = 0, usage = 0 }: StorageEstimate,
): StorageShortage | null {
  const free = Math.max(0, quota - usage);
  if (quota <= 0 || needed <= free || free >= REPORTED_FREE_CEILING)
    return null;
  return { neededBytes: needed, freeBytes: free };
}
