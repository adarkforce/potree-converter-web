/** Writes a download to this site's private storage, piece by piece. Every message is answered when it is done. */
export type ToWriter =
  | { readonly folder: string; readonly name: string }
  | { readonly piece: ArrayBuffer }
  | "close";
export type FromWriter = { readonly error?: string; readonly full?: boolean };

type SyncFile = {
  write(bytes: ArrayBuffer, options: { at: number }): number;
  flush(): void;
  close(): void;
};
type Page = {
  onmessage: ((event: MessageEvent<ToWriter>) => void) | null;
  postMessage(message: FromWriter): void;
};

const page = self as unknown as Page;
let file: SyncFile | null = null;
let written = 0;

async function carryOut(message: ToWriter): Promise<void> {
  if (message === "close") {
    file?.flush();
    file?.close();
    file = null;
  } else if ("piece" in message) {
    if (
      file!.write(message.piece, { at: written }) !== message.piece.byteLength
    )
      throw new DOMException("", "QuotaExceededError");
    written += message.piece.byteLength;
  } else {
    const root = await navigator.storage.getDirectory();
    const fileHandle = await (
      await root.getDirectoryHandle(message.folder)
    ).getFileHandle(message.name, { create: true });
    file = await (
      fileHandle as unknown as { createSyncAccessHandle(): Promise<SyncFile> }
    ).createSyncAccessHandle();
  }
}

page.onmessage = ({ data }) => {
  carryOut(data).then(
    () => page.postMessage({}),
    (error: unknown) =>
      page.postMessage({
        error: String(error),
        full:
          error instanceof DOMException && error.name === "QuotaExceededError",
      }),
  );
};
