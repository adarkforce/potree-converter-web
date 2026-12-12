import { directoryEntries, removeIfPresent } from "./opfs.js";

/**
 * Temporary folders that a tab keeps while it works, marked by a Web Lock. A tab
 * that is closed, reloaded or killed loses its lock and leaves the folder
 * behind, which a later sweep deletes.
 */

type Release = () => void;

/** Acquires an exclusive Web Lock; call the result to release it. */
export async function holdLock(name: string): Promise<Release> {
  let release: Release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await new Promise<void>((acquired, failed) => {
    navigator.locks
      .request(name, () => {
        acquired();
        return held;
      })
      .catch(failed);
  });
  return release;
}

/** Locks this context already waits for (see sweepFolders). */
const awaited = new Set<string>();

/**
 * Deletes the folders of `root` that no lock marks any more. `lockOf` names the
 * lock that a folder holds while it is in use; `belongs` picks the folders that
 * this sweep may touch (all of them by default). Returns how many went.
 */
export async function sweepFolders(
  root: FileSystemDirectoryHandle,
  lockOf: (folder: string) => string,
  belongs: (folder: string) => boolean = () => true,
): Promise<number> {
  const names: string[] = [];
  for await (const [name] of directoryEntries(root))
    if (belongs(name)) names.push(name);
  // After the folders: each is created under its lock, so one that is listed
  // here and not locked below was really abandoned, and did not just start.
  const { held = [], pending = [] } = await navigator.locks.query();
  const locked = new Set([...held, ...pending].map((lock) => lock.name));
  const abandoned: string[] = [];
  for (const name of names) {
    const lock = lockOf(name);
    if (!locked.has(lock)) {
      abandoned.push(name);
    } else if (!awaited.has(lock)) {
      // Running, or killed a moment ago: a terminated converter takes seconds
      // to let go. Queue for its lock and delete whatever is left then (a
      // finished one has already moved its folder away).
      awaited.add(lock);
      void navigator.locks
        .request(lock, () => removeIfPresent(root, name))
        .catch(() => {})
        .finally(() => awaited.delete(lock));
    }
  }
  // One folder that cannot be removed now does not keep the others: the next sweep tries it again.
  for (const name of abandoned)
    await removeIfPresent(root, name).catch(() => {});
  return abandoned.length;
}
