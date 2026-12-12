import {
  findOctree,
  octreesDirectory,
  removeOctree,
  removeOrphans,
  writeEntry,
  type StoredOctree,
} from "./catalog.js";
import { moveDirectory, removeIfPresent, STORAGE_DIRECTORY } from "./opfs.js";
import { holdLock, sweepFolders } from "./lockedFolders.js";

/**
 * Crash-safe output. A conversion writes into `staging/<id>.<nonce>` while it
 * holds a Web Lock named after that directory, then commits under one
 * exclusive lock: the directory moves to `octrees/<id>` and the catalog entry
 * is written last. A tab that is closed, reloaded or killed leaves a staging
 * directory without a lock, which the next sweep deletes.
 */
const STAGING = "staging";
const COMMIT_LOCK = `${STORAGE_DIRECTORY}:commit`;
const STAGING_LOCK = `${STORAGE_DIRECTORY}:staging:`;

export type Staging = {
  readonly name: string;
  readonly directory: FileSystemDirectoryHandle;
  readonly release: () => void;
};

/** Runs `task` while no other tab commits, deletes or sweeps. */
export async function exclusively<T>(task: () => Promise<T>): Promise<T> {
  const release = await holdLock(COMMIT_LOCK);
  try {
    return await task();
  } finally {
    release();
  }
}

export async function openStaging(
  storage: FileSystemDirectoryHandle,
  id: string,
): Promise<Staging> {
  const name = `${id}.${crypto.randomUUID().slice(0, 8)}`;
  const release = await holdLock(`${STAGING_LOCK}${name}`);
  const root = await storage.getDirectoryHandle(STAGING, { create: true });
  return {
    name,
    directory: await root.getDirectoryHandle(name, { create: true }),
    release,
  };
}

/** Path of a staging directory from the OPFS root, where the converter mounts it. */
export function stagingPath(staging: Staging): string {
  return `${STORAGE_DIRECTORY}/${STAGING}/${staging.name}`;
}

/**
 * Publishes a finished conversion. Each step can be interrupted: an entry only
 * ever names a complete octree, and anything without an entry is swept later.
 * When another tab published the same source meanwhile, that octree stays
 * (a viewer may be reading it) and this one is discarded.
 */
export async function commitStaging(
  storage: FileSystemDirectoryHandle,
  staging: Staging,
  octree: StoredOctree,
): Promise<StoredOctree> {
  try {
    return await exclusively(async () => {
      const root = await storage.getDirectoryHandle(STAGING, { create: true });
      const existing = await findOctree(storage, octree.id, octree.converter);
      if (existing) {
        await removeIfPresent(root, staging.name);
        return existing;
      }
      await removeOctree(storage, octree.id);
      await moveDirectory(
        staging.directory,
        await octreesDirectory(storage),
        octree.id,
      );
      await writeEntry(storage, octree);
      await removeIfPresent(root, staging.name);
      return octree;
    });
  } finally {
    staging.release();
  }
}

export async function discardStaging(
  storage: FileSystemDirectoryHandle,
  staging: Staging,
): Promise<void> {
  try {
    await removeIfPresent(
      await storage.getDirectoryHandle(STAGING, { create: true }),
      staging.name,
    );
  } finally {
    staging.release();
  }
}

/** Deletes what interrupted conversions left behind. Returns how many directories went. */
export async function sweep(
  storage: FileSystemDirectoryHandle,
): Promise<number> {
  return exclusively(async () => {
    const root = await storage.getDirectoryHandle(STAGING, { create: true });
    const abandoned = await sweepFolders(
      root,
      (name) => `${STAGING_LOCK}${name}`,
    );
    return abandoned + (await removeOrphans(storage));
  });
}
