import {
  holdLock,
  sweepFolders,
} from "potree-converter-web/internal/lockedFolders";
import {
  parseLasHeader,
  storageNeeded,
  storageShortage,
  UnsupportedFileError,
  type LasHeader,
} from "potree-converter-web";
import { formatBytes } from "../ui/format.js";
import type { FromWriter, ToWriter } from "./fileWriter.worker.js";
import type { Version } from "./links.js";

/** An answer whose file has not been read yet. */
type ServedFile = {
  readonly response: Response;
  readonly version: Version;
  readonly name: string;
};
/** A file on this device until `remove` is called. */
export type Downloaded = { readonly file: File; remove(): Promise<void> };

/** One folder for each download, with a name that no other application on this origin uses. A tab that is closed leaves it behind, without the lock of the same name. */
const FOLDER = "potree-converter-web-download-";
/** Pieces of the network are small. Written together they take fewer trips to the worker. */
const PIECE_BYTES = 4 * 1024 * 1024;
const FULL = "There is not enough room for this file in the browser's storage.";
const WORKER_STOPPED = "its worker has stopped";

/** Asks the server for the file: the answer's headers, before its body is read. */
export async function requestFile(
  address: string,
  signal: AbortSignal,
): Promise<ServedFile> {
  const url = new URL(address);
  // Not through the browser's cache, which would keep gigabytes a second time.
  const response = await fetch(url, {
    signal,
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  }).catch((cause: unknown) => {
    signal.throwIfAborted();
    throw new Error(
      `${url.host} cannot be reached, or does not let other pages read its files. Download the file and open it from your computer.`,
      { cause },
    );
  });
  if (!response.ok || !response.body) {
    void response.body?.cancel();
    throw new Error(
      `There is no file at this link: ${url.host} answers ${response.status}.`,
    );
  }
  const length = Number(response.headers.get("Content-Length"));
  return {
    response,
    name: nameOf(address),
    version: {
      bytes: length > 0 ? length : null,
      modified: response.headers.get("Last-Modified"),
    },
  };
}

/** The version of the file that is there now, or null when its server does not say in time. */
export async function versionNow(address: string): Promise<Version | null> {
  // Not a HEAD request, which links signed for one download refuse.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 5_000);
  try {
    return (await requestFile(address, abort.signal)).version;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

/** Writes the file to the disk as it arrives, whatever its size. Stops at the first bytes of anything but a LAS or LAZ file. */
export async function download(
  { response, version, name }: ServedFile,
  signal: AbortSignal,
  onProgress: (fraction: number | null) => void,
): Promise<Downloaded> {
  const root = await navigator.storage.getDirectory();
  const reader = response.body!.getReader();
  onProgress(version.bytes && 0);
  const pieces = inPieces(reader, (received) =>
    onProgress(version.bytes && Math.min(1, received / version.bytes)),
  );
  const folder = FOLDER + crypto.randomUUID();
  const release = await holdLock(folder);
  const remove = async () => {
    await root.removeEntry(folder, { recursive: true }).catch(() => {});
    release();
  };
  const writer = new Writer();
  try {
    const first = await pieces.next();
    await checkRoom(version.bytes, headerOf(first.value));
    await root.getDirectoryHandle(folder, { create: true });
    await writer.send({ folder, name });
    for (let piece = first; !piece.done; piece = await pieces.next()) {
      signal.throwIfAborted();
      await writer.send({ piece: piece.value }, [piece.value]);
    }
    await writer.close();
    return {
      file: await (
        await (await root.getDirectoryHandle(folder)).getFileHandle(name)
      ).getFile(),
      remove,
    };
  } catch (error) {
    void reader.cancel().catch(() => {});
    await writer.close().catch(() => {});
    await remove();
    signal.throwIfAborted();
    throw error instanceof TypeError
      ? new Error(
          "The connection was lost before the whole file had arrived.",
          { cause: error },
        )
      : error;
  }
}

/** Deletes the files of downloads whose tab was closed. */
export async function removeAbandoned(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  await sweepFolders(
    root,
    (name) => name,
    (name) => name.startsWith(FOLDER),
  ).catch(() => {});
}

async function* inPieces(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onReceived: (bytes: number) => void,
): AsyncGenerator<ArrayBuffer, undefined> {
  let parts: Uint8Array[] = [];
  let bytes = 0;
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (value) {
      parts.push(value);
      bytes += value.byteLength;
      onReceived((received += value.byteLength));
    }
    if (bytes >= PIECE_BYTES || (done && bytes > 0)) {
      yield joined(parts, bytes);
      parts = [];
      bytes = 0;
    }
    if (done) return undefined;
  }
}

function joined(parts: readonly Uint8Array[], bytes: number): ArrayBuffer {
  const whole = new Uint8Array(bytes);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.byteLength;
  }
  return whole.buffer;
}

/**
 * The header of the file, from its first bytes: this must be a LAS or LAZ file, and one that can be converted. Its size is
 * not checked here: a server that compresses the transfer reports the compressed length. The converter checks it on the file.
 */
function headerOf(piece: ArrayBuffer | undefined): LasHeader {
  try {
    return parseLasHeader(piece ?? new ArrayBuffer(0), Infinity);
  } catch (cause) {
    if (cause instanceof UnsupportedFileError && cause.code === "not-las")
      throw new Error(
        "This link does not lead to a LAS or LAZ file. It may lead to a page about it: look for the link of its download button.",
        { cause },
      );
    throw cause;
  }
}

/** The file itself stays on the disk next to the octree and the temporary files that its conversion takes. */
async function checkRoom(
  bytes: number | null,
  header: LasHeader,
): Promise<void> {
  if (bytes === null) return;
  const needed = bytes + storageNeeded(header, bytes, "brotli");
  const estimate = await navigator.storage.estimate();
  const shortage = storageShortage(needed, estimate);
  if (shortage === null) return;
  throw new Error(
    `Downloading and converting this file takes about ${formatBytes(shortage.neededBytes)}, and the browser has ${formatBytes(shortage.freeBytes)} for this page.`,
  );
}

/** The last part of the address, as the file's name. */
export function nameOf(address: string): string {
  const last = new URL(address).pathname.split("/").at(-1) ?? "";
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    // A lone percent sign.
  }
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(-100);
  return /[^.\s]/.test(safe) ? safe : "cloud";
}

class Writer {
  private readonly worker = new Worker(
    new URL("./fileWriter.worker.ts", import.meta.url),
    { type: "module" },
  );
  private onReply: ((reply: FromWriter) => void) | null = null;
  private broken = false;
  private closed = false;

  constructor() {
    this.worker.onmessage = ({ data }: MessageEvent<FromWriter>) =>
      this.onReply?.(data);
    // Also when it could not be loaded, which may be before anybody waits for it.
    this.worker.onerror = () => {
      this.broken = true;
      this.onReply?.({ error: WORKER_STOPPED });
    };
  }

  send(message: ToWriter, transfer: Transferable[] = []): Promise<void> {
    return new Promise((resolve, reject) => {
      this.onReply = ({ error, full }) => {
        if (error)
          reject(
            new Error(full ? FULL : `The file could not be written: ${error}.`),
          );
        else resolve();
      };
      if (this.broken) this.onReply({ error: WORKER_STOPPED });
      else this.worker.postMessage(message, transfer);
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.send("close").finally(() => this.worker.terminate());
  }
}
