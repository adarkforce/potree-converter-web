/** Operations on the origin private file system, used by both the page and the worker. */

/** Everything this library stores lives in this OPFS directory, so it never meets another app on the same origin. */
export const STORAGE_DIRECTORY = "potree-converter-web";

export type StoredFile = { readonly path: string; readonly size: number };

type Movable = {
  move?: (
    destination: FileSystemDirectoryHandle,
    name: string,
  ) => Promise<void>;
};

/** The library's own directory in the origin private file system. */
export async function openStorage(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(STORAGE_DIRECTORY, { create: true });
}

/** Typed async iteration over a directory (`entries()` is missing from lib.dom). */
export function directoryEntries(
  directory: FileSystemDirectoryHandle,
): AsyncIterable<[string, FileSystemHandle]> {
  return (
    directory as unknown as {
      entries(): AsyncIterable<[string, FileSystemHandle]>;
    }
  ).entries();
}

export async function isEmpty(
  directory: FileSystemDirectoryHandle,
): Promise<boolean> {
  for await (const _entry of directoryEntries(directory)) return false;
  return true;
}

export async function listFiles(
  directory: FileSystemDirectoryHandle,
  prefix = "",
): Promise<StoredFile[]> {
  const files: StoredFile[] = [];
  for await (const [name, handle] of directoryEntries(directory)) {
    const path = `${prefix}${name}`;
    if (handle.kind === "directory")
      files.push(
        ...(await listFiles(handle as FileSystemDirectoryHandle, `${path}/`)),
      );
    else
      files.push({
        path,
        size: (await (handle as FileSystemFileHandle).getFile()).size,
      });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** The directory `name` of `parent`, or null when it does not exist. */
export async function findDirectory(
  parent: FileSystemDirectoryHandle,
  name: string,
): Promise<FileSystemDirectoryHandle | null> {
  try {
    return await parent.getDirectoryHandle(name);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** The size of a file, or null when it does not exist. */
export async function fileSize(
  directory: FileSystemDirectoryHandle,
  name: string,
): Promise<number | null> {
  try {
    return (await (await directory.getFileHandle(name)).getFile()).size;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

export async function readBytes(
  directory: FileSystemDirectoryHandle,
  name: string,
): Promise<Uint8Array> {
  return new Uint8Array(
    await (await (await directory.getFileHandle(name)).getFile()).arrayBuffer(),
  );
}

export async function removeIfPresent(
  directory: FileSystemDirectoryHandle,
  name: string,
): Promise<void> {
  try {
    await directory.removeEntry(name, { recursive: true });
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

/** Moves a directory: one rename where the browser supports it, otherwise file by file. */
export async function moveDirectory(
  source: FileSystemDirectoryHandle,
  destinationParent: FileSystemDirectoryHandle,
  name: string,
): Promise<void> {
  const movable = source as unknown as Movable;
  if (typeof movable.move === "function") {
    try {
      await movable.move(destinationParent, name);
      return;
    } catch {
      // Only files can be moved in some browsers.
    }
  }
  await moveContents(
    source,
    await destinationParent.getDirectoryHandle(name, { create: true }),
  );
}

async function moveContents(
  source: FileSystemDirectoryHandle,
  destination: FileSystemDirectoryHandle,
): Promise<void> {
  const entries: [string, FileSystemHandle][] = [];
  for await (const entry of directoryEntries(source)) entries.push(entry);
  for (const [name, handle] of entries) {
    if (handle.kind === "directory") {
      await moveContents(
        handle as FileSystemDirectoryHandle,
        await destination.getDirectoryHandle(name, { create: true }),
      );
      continue;
    }
    const movable = handle as unknown as Movable;
    if (typeof movable.move === "function")
      await movable.move(destination, name);
    else await copyFile(handle as FileSystemFileHandle, destination, name);
  }
}

export type CopyOptions = {
  readonly signal?: AbortSignal;
  /** Called with the bytes of each piece as it is written. */
  readonly onBytes?: (bytes: number) => void;
};

/** Streams a file into `destination/name`, whatever its size. */
export async function copyFile(
  file: FileSystemFileHandle,
  destination: FileSystemDirectoryHandle,
  name: string,
  { signal, onBytes }: CopyOptions = {},
): Promise<void> {
  const target = await destination.getFileHandle(name, { create: true });
  const count = new TransformStream<
    Uint8Array<ArrayBuffer>,
    Uint8Array<ArrayBuffer>
  >({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      onBytes?.(chunk.byteLength);
    },
  });
  await (
    await file.getFile()
  )
    .stream()
    .pipeThrough(count)
    .pipeTo(await target.createWritable(), signal ? { signal } : {});
}

export function isMissing(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "NotFoundError" || error.name === "TypeMismatchError")
  );
}
