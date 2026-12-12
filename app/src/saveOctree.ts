import {
  exportOctree,
  openOctreeFile,
  type StoredOctree,
} from "potree-converter-web";
import { withoutExtension } from "./ui/format.js";

/** Browsers refuse folder names that end with a dot or a space. */
export function folderName(sourceName: string): string {
  return withoutExtension(sourceName).replace(/[. ]+$/, "") || "cloud";
}

type DirectoryPicker = (options: {
  id: string;
  mode: "readwrite";
}) => Promise<FileSystemDirectoryHandle>;

/** Copies an octree's three files out of the browser: into a folder where it can, as downloads elsewhere. */
export async function saveOctree(
  octree: StoredOctree,
  onProgress: (progress: number) => void,
): Promise<void> {
  const picker = (window as { showDirectoryPicker?: DirectoryPicker })
    .showDirectoryPicker;
  if (!picker) return downloadFiles(octree);
  let chosen: FileSystemDirectoryHandle;
  try {
    chosen = await picker.call(window, { id: "octrees", mode: "readwrite" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return; // the person closed the dialog
    throw error;
  }
  await exportOctree(
    octree,
    await chosen.getDirectoryHandle(folderName(octree.sourceName), {
      create: true,
    }),
    { onProgress },
  );
}

async function downloadFiles(octree: StoredOctree): Promise<void> {
  for (const { path } of octree.files) {
    const url = URL.createObjectURL(await openOctreeFile(octree.id, path));
    const link = document.createElement("a");
    link.href = url;
    link.download = path;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
