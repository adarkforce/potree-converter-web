/** Reads and decodes nodes of COPC files, and answers with those of their points that are in a box. */
import { compact, restore } from "../points/compact.js";
import {
  buffersOf,
  warmDecoder,
  withDecoder,
  type Decoder,
  type Packed,
} from "../points/decoder.js";
import { WrongContent } from "../net/range.js";
import { readInPieces } from "../net/readPart.js";
import type { CopcResult, CopcRequest } from "./copcPoints.js";
import { NodeCache } from "./nodeCache.js";

type Page = {
  onmessage: ((event: MessageEvent<CopcRequest>) => void) | null;
  postMessage(message: CopcResult, transfer: Transferable[]): void;
};
type PointsRequest = Extract<CopcRequest, { node: unknown }>;
/** `waiting`: the questions that it answers. `came`: the node's bytes are here. */
type Job = {
  readonly abort: AbortController;
  readonly waiting: Set<number>;
  came: boolean;
  result: Promise<unknown>;
};

const page = self as unknown as Page;
/** See CopcPoints. */
let cancelled: Int32Array | null = null;
/** The worker is named after its place among so many. */
const [, COUNT = "1"] = self.name.split(" of ");
const cache = diskBytes().then((bytes) =>
  NodeCache.open(self.name, bytes / 2 / Number(COUNT)),
);
// While the worker waits for its first node, not after the node has come.
warmDecoder();

/**
 * On the disk, all workers of a page together: a tenth of what the browser allows this site, and no more than half of what is left of it,
 * between 250 MB and 4 GB. 1 GB where the browser does not tell.
 */
async function diskBytes(): Promise<number> {
  try {
    const { quota, usage = 0 } = await navigator.storage.estimate();
    if (!quota) return 1e9;
    return Math.min(
      4e9,
      Math.max(250e6, Math.min(quota * 0.1, (quota - usage) * 0.5)),
    );
  } catch {
    return 1e9;
  }
}

/** Records of nodes that more than one box has points of. */
const KEPT_BYTES = 24e6;
const kept = new Map<string, Uint8Array>();
let keptBytes = 0;
const jobs = new Map<string, Job>();
const jobOf = new Map<number, string>();

/**
 * A node begins with its first point and the number of points. Then come the sizes of its layers, and the layers: nine,
 * one more for colours (format 7 and 8), one more for near infrared (8), and one for each extra byte.
 */
const LAYERS: Readonly<
  Record<number, { readonly layers: number; readonly bytes: number }>
> = {
  6: { layers: 9, bytes: 30 },
  7: { layers: 10, bytes: 36 },
  8: { layers: 11, bytes: 38 },
};
/** Those up to the intensity. The others are the scan angle, the user data, the source and the time: a third of the bytes, and not shown. */
const LAYERS_USED = 5;
/** Nodes have a few megabytes. */
const LARGEST_NODE = 256 * 1024 * 1024;

/** The page gives up only what is still coming: what has come is decoded, and kept on the disk. */
function hasCome(id: number): void {
  page.postMessage({ came: id }, []);
}

/** The points of a node, from the disk or else from the network, for `finish`, which gets the decoder that has them. `came`: its bytes are here. */
async function load<T>(
  ask: PointsRequest,
  signal: AbortSignal,
  goOn: () => void,
  finish: (decoder: Decoder) => T,
  came: () => void,
): Promise<T> {
  const {
    addresses: [address],
    node,
  } = ask;
  const open = await cache;
  const stored = await open?.read(address!, node.offset);
  signal.throwIfAborted();
  if (stored?.form === "points") {
    const records = await restore(stored.bytes, node.points);
    if (records) {
      came();
      return withDecoder((decoder) => {
        goOn();
        decoder.putRecords(records);
        return finish(decoder);
      });
    }
  }
  const bytes =
    stored?.form === "laz" ? stored.bytes : await download(ask, signal);
  came();
  const decode = (from: Uint8Array) =>
    withDecoder((decoder) => {
      goOn();
      decoder.decodeCopc(from, node.points, ask.recordBytes, ask.format, goOn);
      return {
        result: finish(decoder),
        records: open ? decoder.records(node.points) : null,
      };
    });
  try {
    const { result, records } = await decode(bytes).catch(
      async (error: unknown) => {
        // What is on the disk can be damaged. Then it is downloaded again.
        if (!(error instanceof WrongContent) || bytes !== stored?.bytes)
          throw error;
        return decode(await download(ask, signal));
      },
    );
    if (records)
      void compact(records).then(
        (points) =>
          open?.write(address!, node.offset, { form: "points", bytes: points }),
        () => {},
      ); // no memory for it: it is downloaded again
    return result;
  } catch (error) {
    // Given up after all of it had come.
    if (!(error instanceof WrongContent) && bytes !== stored?.bytes)
      void open?.write(address!, node.offset, { form: "laz", bytes });
    throw error;
  }
}

/** A node from its beginning to the end of the layers in use. */
async function download(
  { addresses, node, recordBytes, format, part, survey }: PointsRequest,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const kind = LAYERS[format];
  if (!kind || recordBytes < kind.bytes)
    throw new WrongContent(
      "The points of this file are of a kind that cannot be read here.",
    );
  const layers = kind.layers + recordBytes - kind.bytes;
  const head = recordBytes + 4 + layers * 4;
  const read = (from: number, to: number) =>
    readInPieces(
      addresses,
      { offset: node.offset + from, size: to - from },
      signal,
      (bytes) => page.postMessage({ read: bytes }, []),
    );
  if (node.size < head || node.size > LARGEST_NODE)
    throw new WrongContent("The index does not say where a node is.");
  const asked = Math.min(
    node.size,
    Math.max(head, Math.ceil(node.size * part)),
  );
  const first = await read(0, asked);
  const sizes = new DataView(first.buffer);
  if (sizes.getUint32(recordBytes, true) !== node.points)
    throw new WrongContent(
      "A node does not have the points that the index says.",
    );
  const upTo = (end: number) =>
    Array.from({ length: end }, (_, layer) =>
      sizes.getUint32(recordBytes + 4 + layer * 4, true),
    ).reduce((sum, size) => sum + size, head);
  const needed = upTo(LAYERS_USED);
  if (upTo(layers) > node.size) throw new WrongContent("A node is damaged.");
  let bytes = first;
  if (needed > asked) {
    bytes = new Uint8Array(needed);
    bytes.set(first);
    bytes.set(await read(asked, needed), asked);
  }
  page.postMessage({ used: needed / node.size, survey }, []);
  return bytes.slice(0, needed);
}

function keep(key: string, points: Uint8Array): void {
  keptBytes += points.length - (kept.get(key)?.length ?? 0);
  kept.set(key, points);
  for (const [old, { length }] of kept) {
    if (keptBytes <= KEPT_BYTES || old === key) return;
    kept.delete(old);
    keptBytes -= length;
  }
}

/** Does the work once for all questions with the same key. */
function jobFor<T>(
  key: string,
  ask: PointsRequest,
  finish: (decoder: Decoder) => T,
): Promise<T> {
  let job = jobs.get(key);
  if (!job) {
    const abort = new AbortController();
    const waiting = new Set<number>();
    const goOn = () => {
      // Messages are only read when a node is finished. This is seen at once.
      if (
        cancelled &&
        [...waiting].every(
          (id) => Atomics.load(cancelled!, id % cancelled!.length) === id,
        )
      )
        abort.abort();
      abort.signal.throwIfAborted();
    };
    const made: Job = {
      abort,
      waiting,
      came: false,
      result: Promise.resolve(),
    };
    const came = () => {
      made.came = true;
      for (const id of waiting) hasCome(id);
    };
    made.result = load(ask, abort.signal, goOn, finish, came).finally(() => {
      if (jobs.get(key)?.abort === abort) jobs.delete(key);
    });
    jobs.set(key, (job = made));
  }
  if (job.came) hasCome(ask.id);
  job.waiting.add(ask.id);
  jobOf.set(ask.id, key);
  return job.result as Promise<T>;
}

async function recordsOf(ask: PointsRequest): Promise<Uint8Array> {
  const key = `${ask.addresses[0]} ${ask.node.offset}`;
  const known = kept.get(key);
  if (known) {
    hasCome(ask.id);
    kept.delete(key);
    kept.set(key, known);
    return known;
  }
  return jobFor(key, ask, (decoder) => {
    const records = decoder.records(ask.node.points);
    keep(key, records);
    return records;
  });
}

async function packedFor(ask: PointsRequest): Promise<Packed> {
  const pack = (decoder: Decoder) =>
    decoder.packRecords(ask.frame, ask.min, ask.max, ask.forWebGL);
  if (!ask.shared) return jobFor(`${ask.id}`, ask, pack);
  const records = await recordsOf(ask);
  return withDecoder((decoder) => {
    decoder.putRecords(records);
    return pack(decoder);
  });
}

/** Nobody waits for it any more. */
function cancel(id: number): void {
  const key = jobOf.get(id);
  const job = key === undefined ? undefined : jobs.get(key);
  jobOf.delete(id);
  if (!job?.waiting.delete(id) || job.waiting.size > 0) return;
  jobs.delete(key!);
  job.abort.abort();
}

page.onmessage = ({ data }) => {
  if ("cancelled" in data) {
    cancelled = data.cancelled;
    return;
  }
  if ("cancel" in data) return cancel(data.cancel);
  const { id } = data;
  packedFor(data)
    .then(
      (packed) => page.postMessage({ id, packed }, buffersOf(packed)),
      (error: unknown) =>
        page.postMessage(
          { id, error: String(error), wrong: error instanceof WrongContent },
          [],
        ),
    )
    .finally(() => jobOf.delete(id));
};
