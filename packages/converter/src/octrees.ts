import {
  listWholeOctrees,
  octreesDirectory,
  removeOctree,
  type StoredOctree,
} from "./storage/catalog.js";
import { copyFile, openStorage } from "./storage/opfs.js";
import { exclusively, sweep } from "./storage/staging.js";
import { CONVERTER_MARK } from "./worker/converterMark.js";

/**
 * Whether the converter of this version of the package made the octree. One
 * made by another may have had defects, or other attributes: `convert` would make it again.
 */
export function madeByThisConverter(octree: StoredOctree): boolean {
  return octree.converter === CONVERTER_MARK;
}

/**
 * The octrees stored on this device by this origin, newest first. Also deletes,
 * in the background, what conversions interrupted by a closed tab left behind.
 */
export async function listOctrees(): Promise<StoredOctree[]> {
  const storage = await openStorage();
  void sweep(storage).catch(() => {});
  return listWholeOctrees(storage);
}

/** Deletes a stored octree. A viewer that is showing it stops finding new nodes. */
export async function deleteOctree(id: string): Promise<void> {
  const storage = await openStorage();
  await exclusively(() => removeOctree(storage, id));
}

/** One file of an octree ("metadata.json", "hierarchy.bin" or "octree.bin"), read from disk as it is used. */
export async function openOctreeFile(id: string, name: string): Promise<File> {
  const directory = await openOctreeDirectory(id);
  return (await directory.getFileHandle(name)).getFile();
}

async function openOctreeDirectory(
  id: string,
): Promise<FileSystemDirectoryHandle> {
  const octrees = await octreesDirectory(await openStorage());
  return octrees.getDirectoryHandle(id);
}

export type ExportOptions = {
  readonly signal?: AbortSignal;
  /** Receives the share copied so far, 0 to 1. */
  readonly onProgress?: (progress: number) => void;
};

/**
 * Copies an octree into a directory chosen by the person (showDirectoryPicker).
 * Any Potree 2 viewer opens the result once it is on a web server.
 */
export async function exportOctree(
  octree: StoredOctree,
  destination: FileSystemDirectoryHandle,
  { signal, onProgress }: ExportOptions = {},
): Promise<void> {
  const source = await openOctreeDirectory(octree.id);
  const total = octree.files.reduce((sum, file) => sum + file.size, 0);
  let copied = 0;
  const onBytes = (bytes: number) => onProgress?.((copied += bytes) / total);
  for (const file of octree.files) {
    await copyFile(
      await source.getFileHandle(file.path),
      destination,
      file.path,
      { onBytes, ...(signal ? { signal } : {}) },
    );
  }
}

/**
 * Asks the browser not to evict the stored octrees when disk space runs low.
 * Browsers decide on their own, or ask the person. Never throws.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    return (
      (await navigator.storage.persisted()) ||
      (await navigator.storage.persist())
    );
  } catch {
    return false;
  }
}
