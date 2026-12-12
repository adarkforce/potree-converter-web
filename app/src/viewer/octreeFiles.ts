import { OctreeRequestManager } from "potree-converter-web";
import type { Frame } from "../points/frame.js";
import type { Packed } from "../points/decoder.js";
import { isRefusal, partOf, rangeOf, type Place } from "../net/range.js";

/** Where an octree is read from. */
export type OctreeFiles = {
  metadata(): Promise<Response>;
  /** Rejects with an UnreadableOctree when asking again is of no use, and with a WrongContent when only this part is at fault. */
  read(
    file: "hierarchy.bin" | "octree.bin",
    place: Place,
    signal: AbortSignal,
  ): Promise<ArrayBuffer>;
  /**
   * Where a node's points are not a part of a file: the pieces that they come in. The hierarchy only estimates how many they are.
   * `hasCome`: called once, when all their bytes are here and only this computer's work is left.
   */
  points?(
    place: Place,
    frame: Frame,
    forWebGL: boolean,
    signal: AbortSignal,
    hasCome: () => void,
  ): Promise<readonly Packed[]>;
  /** More than these at once are not worth their download, unless the person asks for them. */
  readonly enoughPoints?: number;
  /** So far, over the network. */
  readonly bytesRead?: number;
  /** Called when the cloud is not shown any more. */
  close?(): void;
};

/** Its message is for the person. */
export class UnreadableOctree extends Error {}

/** An octree in this browser's storage. Another tab can delete it at any moment. */
export class StoredFiles implements OctreeFiles {
  private readonly storage: OctreeRequestManager;

  constructor(id: string) {
    this.storage = new OctreeRequestManager(id);
  }

  metadata(): Promise<Response> {
    return this.fetch("metadata.json");
  }

  async read(file: string, place: Place): Promise<ArrayBuffer> {
    return partOf(
      await this.fetch(file, { headers: rangeOf(place) }),
      Number(place.size),
    );
  }

  private async fetch(file: string, init?: RequestInit): Promise<Response> {
    try {
      return await this.storage.fetch(await this.storage.getUrl(file), init);
    } catch (cause) {
      throw new UnreadableOctree(
        "This cloud is no longer stored: it was deleted in another tab.",
        { cause },
      );
    }
  }
}

/** An octree on a web server, which has to answer Range requests and, when it is another site, allow this one (CORS). */
export class ServedFiles implements OctreeFiles {
  private readonly folder: URL;
  /** Those of which parts have arrived: an error now can pass. */
  private readonly works = new Set<string>();
  private downloaded = 0;
  /** metadata.json, asked for before it was needed: for the first metadata() only, so that reading again asks again. */
  private first: Promise<Response> | null = null;

  /** `address` is that of metadata.json, or of the folder it is in. */
  constructor(address: string) {
    const url = new URL(address, location.href);
    url.pathname = url.pathname.replace(/\/?(metadata\.json)?$/, "/");
    this.folder = url;
  }

  /** Asks for metadata.json now, while the page sets up what draws, for the first metadata() to take. */
  prefetch(): this {
    this.first = this.fetch("metadata.json", {});
    void this.first.catch(() => {}); // metadata() says why, if it is ever asked for
    return this;
  }

  get bytesRead(): number {
    return this.downloaded;
  }

  async metadata(): Promise<Response> {
    const asked = this.first ?? this.fetch("metadata.json", {});
    this.first = null;
    const response = await asked.catch((cause: unknown) => {
      throw new UnreadableOctree(
        `${this.folder.host} cannot be reached, or does not allow other sites to read this cloud (CORS).`,
        { cause },
      );
    });
    if (!response.ok)
      throw new UnreadableOctree(
        `There is no cloud at this address: ${this.folder.host} answers ${response.status}.`,
      );
    return response;
  }

  async read(
    file: string,
    place: Place,
    signal: AbortSignal,
  ): Promise<ArrayBuffer> {
    const response = await this.fetch(file, {
      headers: rangeOf(place),
      signal,
    });
    if (response.status === 200) {
      // The whole file is on its way, which can be terabytes.
      void response.body?.cancel();
      throw new UnreadableOctree(
        `${this.folder.host} only sends whole files, and a cloud is read in parts: it needs a server that answers Range requests.`,
      );
    }
    if (!this.works.has(file) && isRefusal(response.status))
      throw new UnreadableOctree(
        `${this.folder.host} answers ${response.status} for ${file}, which is part of this cloud.`,
      );
    const bytes = await partOf(response, Number(place.size));
    this.works.add(file);
    this.downloaded += bytes.byteLength;
    return bytes;
  }

  /**
   * Not through the browser's cache: Chrome makes requests for parts of the same
   * file wait for each other there, one at a time.
   */
  private fetch(file: string, init: RequestInit): Promise<Response> {
    const url = new URL(this.folder);
    url.pathname += file;
    return fetch(url, { ...init, credentials: "omit", cache: "no-store" });
  }
}
