import { openOctreeFile } from "./octrees.js";

const SCHEME = "potree-opfs:";
const RANGE = /^bytes=(\d+)-(\d+)?$/;

/**
 * Lets potree-core read a stored octree straight from the browser's storage:
 *
 *   potree.loadPointCloud("metadata.json", new OctreeRequestManager(octree.id))
 *
 * It answers Range requests, so only the nodes on screen are read.
 */
export class OctreeRequestManager {
  private readonly files = new Map<string, Promise<File>>();

  constructor(private readonly id: string) {}

  async getUrl(url: string): Promise<string> {
    return `${SCHEME}${this.id}/${url.replace(/^.*\//, "")}`;
  }

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const prefix = `${SCHEME}${this.id}/`;
    const name = url.startsWith(prefix) ? url.slice(prefix.length) : "";
    if (!/^[\w.-]+$/.test(name))
      throw new Error(`Not a file of this octree: ${url}`);
    const file = await this.open(name);

    const range = new Headers(init?.headers).get("Range");
    if (!range)
      return new Response(file, {
        status: 200,
        headers: { "Content-Length": String(file.size) },
      });
    const [, first, last] = RANGE.exec(range) ?? [];
    const start = Number(first);
    const end = Math.min(
      file.size,
      last === undefined ? file.size : Number(last) + 1,
    );
    if (first === undefined || start >= end)
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${file.size}` },
      });
    return new Response(await file.slice(start, end).arrayBuffer(), {
      status: 206,
      headers: {
        "Content-Length": String(end - start),
        "Content-Range": `bytes ${start}-${end - 1}/${file.size}`,
      },
    });
  }

  /** A stored octree never changes, so each of its files is opened once. */
  private open(name: string): Promise<File> {
    const known = this.files.get(name);
    if (known) return known;
    const opened = openOctreeFile(this.id, name);
    this.files.set(name, opened);
    opened.catch(() => this.files.delete(name));
    return opened;
  }
}
