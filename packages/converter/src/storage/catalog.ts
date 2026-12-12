import {
  directoryEntries,
  fileSize,
  findDirectory,
  isMissing,
  removeIfPresent,
  type StoredFile,
} from "./opfs.js";

/** A converted cloud: the directory `octrees/<id>` and the entry that vouches for it. */
export type StoredOctree = {
  /** Fingerprint of the source file, and the options that change the octree; also the name of its directory. */
  readonly id: string;
  readonly sourceName: string;
  readonly sourceBytes: number;
  /** Points announced by the source file's header. */
  readonly sourcePoints: number;
  /** Points stored in the octree. Fewer than `sourcePoints` when the converter dropped duplicates. */
  readonly points: number;
  readonly files: readonly StoredFile[];
  /** ISO 8601. */
  readonly createdAt: string;
  /** Which build of the converter made it. */
  readonly converter: string;
};

type Entry = StoredOctree & { readonly version: number };

const VERSION = 2;
const OCTREES = "octrees";
const CATALOG = "catalog";
const READ_ATTEMPTS = 3;
const READ_RETRY_MS = 50;

export function octreesDirectory(
  storage: FileSystemDirectoryHandle,
): Promise<FileSystemDirectoryHandle> {
  return storage.getDirectoryHandle(OCTREES, { create: true });
}

/** The octree that this converter made of a source, or null unless every file is there with the size it was written with. */
export async function findOctree(
  storage: FileSystemDirectoryHandle,
  id: string,
  converter: string,
): Promise<StoredOctree | null> {
  const catalog = await findDirectory(storage, CATALOG);
  if (!catalog) return null;
  let handle: FileSystemFileHandle;
  try {
    handle = await catalog.getFileHandle(`${id}.json`);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const entry = await readEntry(handle);
  return entry &&
    entry !== "stale" &&
    entry.id === id &&
    entry.converter === converter &&
    (await isWhole(storage, entry))
    ? entry
    : null;
}

/** Every whole octree, newest first. */
export async function listWholeOctrees(
  storage: FileSystemDirectoryHandle,
): Promise<StoredOctree[]> {
  const found: StoredOctree[] = [];
  for (const { entry } of await readCatalog(storage)) {
    if (entry && entry !== "stale" && (await isWhole(storage, entry)))
      found.push(entry);
  }
  return found.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function writeEntry(
  storage: FileSystemDirectoryHandle,
  octree: StoredOctree,
): Promise<void> {
  const catalog = await storage.getDirectoryHandle(CATALOG, { create: true });
  const handle = await catalog.getFileHandle(`${octree.id}.json`, {
    create: true,
  });
  const writable = await handle.createWritable();
  await writable.write(
    JSON.stringify({ ...octree, version: VERSION } satisfies Entry),
  );
  await writable.close();
}

/** Deletes the entry first: an octree without an entry is an orphan, the reverse would be a lie. */
export async function removeOctree(
  storage: FileSystemDirectoryHandle,
  id: string,
): Promise<void> {
  const catalog = await findDirectory(storage, CATALOG);
  if (catalog) await removeIfPresent(catalog, `${id}.json`);
  await removeIfPresent(await octreesDirectory(storage), id);
}

/**
 * Deletes octrees that no entry vouches for, octrees that are no longer whole
 * (nothing lists them any more), and entries written by another version or
 * without an octree. An entry that cannot be read keeps its octree:
 * one failed read is not proof that gigabytes of work are garbage.
 */
export async function removeOrphans(
  storage: FileSystemDirectoryHandle,
): Promise<number> {
  const keep = new Set<string>();
  const octrees = await octreesDirectory(storage);
  for (const { id, entry } of await readCatalog(storage)) {
    if (entry === "stale" || (entry && !(await isWhole(storage, entry)))) {
      await removeIfPresent(
        await storage.getDirectoryHandle(CATALOG),
        `${id}.json`,
      );
    } else {
      keep.add(id);
    }
  }
  const orphans: string[] = [];
  for await (const [name] of directoryEntries(octrees))
    if (!keep.has(name)) orphans.push(name);
  for (const name of orphans) await removeIfPresent(octrees, name);
  return orphans.length;
}

type CatalogRow = {
  readonly id: string;
  readonly entry: StoredOctree | "stale" | null;
};

async function readCatalog(
  storage: FileSystemDirectoryHandle,
): Promise<readonly CatalogRow[]> {
  const catalog = await findDirectory(storage, CATALOG);
  if (!catalog) return [];
  const handles: [string, FileSystemFileHandle][] = [];
  for await (const [name, handle] of directoryEntries(catalog)) {
    if (handle.kind === "file" && name.endsWith(".json"))
      handles.push([
        name.slice(0, -".json".length),
        handle as FileSystemFileHandle,
      ]);
  }
  return Promise.all(
    handles.map(async ([id, handle]) => ({
      id,
      entry: await readEntry(handle),
    })),
  );
}

/** "stale" for an entry of another version, null when it cannot be read. */
async function readEntry(
  handle: FileSystemFileHandle,
): Promise<StoredOctree | "stale" | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      const parsed = JSON.parse(await (await handle.getFile()).text()) as Entry;
      if (typeof parsed.version === "number" && parsed.version !== VERSION)
        return "stale";
      if (isEntry(parsed)) {
        const { version: _version, ...octree } = parsed;
        return octree;
      }
    } catch {
      // A read error or a torn write: tried again below.
    }
    if (attempt >= READ_ATTEMPTS) return null;
    await new Promise((resolve) => setTimeout(resolve, READ_RETRY_MS));
  }
}

function isEntry(value: Partial<Entry> | null): value is Entry {
  return (
    !!value &&
    typeof value.id === "string" &&
    /^[0-9a-f]{64}(-[\w.+-]+)?$/.test(value.id) &&
    typeof value.sourceName === "string" &&
    typeof value.points === "number" &&
    typeof value.createdAt === "string" &&
    typeof value.converter === "string" &&
    Array.isArray(value.files) &&
    value.files.every(
      (file) => typeof file?.path === "string" && typeof file.size === "number",
    )
  );
}

async function isWhole(
  storage: FileSystemDirectoryHandle,
  octree: StoredOctree,
): Promise<boolean> {
  const directory = await findDirectory(
    await octreesDirectory(storage),
    octree.id,
  );
  if (!directory || octree.files.length === 0) return false;
  for (const file of octree.files)
    if ((await fileSize(directory, file.path)) !== file.size) return false;
  return true;
}
