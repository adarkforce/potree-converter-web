import { partOf, rangeOf, WrongContent, type Place } from "./range.js";

/**
 * S3 answers in a fraction of a second. A name that has not answered in this time is left for the next one. It counts
 * from the call, so also the time that the browser keeps a request waiting for a connection: that is why it is long.
 */
const ANSWER_MS = 4_000;
/** Once it has answered, a name that sends no bytes for so long has stalled: the part is asked of the next one, or again later. */
export const STALL_MS = 2_000;
/** A name that could not be reached, or read from, is asked last for so long. */
const LAST_FOR_MS = 60_000;
/** By origin: until when. */
const failing = new Map<string, number>();
/** By origin: when it last answered, or sent bytes of a body. */
const answered = new Map<string, number>();

/** Late or stalled: slow this time, which does not make the name one to avoid. */
class Slow extends Error {}

/**
 * A larger part is asked for in pieces of about this size, side by side over other connections. S3 sends each connection
 * a few hundred kilobytes a second here, so a node of a megabyte, one of those near the top that the picture waits for,
 * took three seconds while twenty smaller ones shared the line. Asking for fewer nodes at once, the coarse first, was
 * slower. Measurements: `docs/performance.md`, Network.
 */
export const PIECE_BYTES = 256 * 1024;

/** `place` cut into pieces of nearly the same size, none much larger than `piece`, in order. */
export function piecesOf(
  place: Place<number>,
  piece = PIECE_BYTES,
): Place<number>[] {
  const count = Math.max(1, Math.round(place.size / piece));
  const startOf = (i: number) => Math.floor((i * place.size) / count);
  return Array.from({ length: count }, (_, i) => ({
    offset: place.offset + startOf(i),
    size: startOf(i + 1) - startOf(i),
  }));
}

/** Like `readPart`, with a larger part read in pieces at once, each from the next name, from the one the part leads to: no two on one name while there are names enough. `came`: the size of each piece, when it is here. */
export async function readInPieces(
  addresses: readonly string[],
  place: Place<number>,
  signal: AbortSignal,
  came: (bytes: number) => void,
  piece = PIECE_BYTES,
): Promise<Uint8Array<ArrayBuffer>> {
  const pieces = piecesOf(place, piece);
  if (pieces.length === 1) {
    const whole = new Uint8Array(await readPart(addresses, place, signal));
    came(whole.length);
    return whole;
  }
  const whole = new Uint8Array(place.size);
  // One that fails fails all: the others are not waited for.
  const failed = new AbortController();
  const stop = AbortSignal.any([signal, failed.signal]);
  const first = firstOf(addresses, place.offset);
  await Promise.all(
    pieces.map(async (one, i) => {
      try {
        const bytes = new Uint8Array(
          await readPart(startingAt(addresses, first + i), one, stop),
        );
        whole.set(bytes, one.offset - place.offset);
        came(bytes.length);
      } catch (error) {
        failed.abort(error);
        throw error;
      }
    }),
  );
  return whole;
}

/** The addresses of a file, from the one that this part of it is read from: parts far apart go to different names, and so over more connections. */
export function rotated(
  addresses: readonly string[],
  offset: number,
): readonly string[] {
  return startingAt(addresses, firstOf(addresses, offset));
}

function firstOf(addresses: readonly string[], offset: number): number {
  return Math.floor(offset / 65_536) % addresses.length;
}

/** From the address at `first`, counted round. */
function startingAt(
  addresses: readonly string[],
  first: number,
): readonly string[] {
  const at = first % addresses.length;
  return at === 0
    ? addresses
    : [...addresses.slice(at), ...addresses.slice(0, at)];
}

/** Part of a file that is at several addresses: from the first one that has it. It is wrong only when all of them have answered. */
export async function readPart(
  addresses: readonly string[],
  place: Place<number>,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  let failure: unknown;
  const ordered = inOrder(addresses);
  for (const [i, address] of ordered.entries()) {
    try {
      return await readFrom(address, place, signal, i < ordered.length - 1);
    } catch (error) {
      signal?.throwIfAborted();
      if (failure === undefined || failure instanceof WrongContent)
        failure = error;
    }
  }
  throw failure;
}

/** `others`: names are left to ask, so one that does not answer is not waited for. A stall is cut off on the last name too, so that the part is asked again. */
async function readFrom(
  address: string,
  place: Place<number>,
  signal: AbortSignal | undefined,
  others: boolean,
): Promise<ArrayBuffer> {
  const { origin } = new URL(address);
  const sent = performance.now();
  const slow = new AbortController();
  const stop = signal ? AbortSignal.any([signal, slow.signal]) : slow.signal;
  let timer = others
    ? setTimeout(() => {
        // Waiting behind others for a connection, while the name answers them, is no reason to avoid it.
        if ((answered.get(origin) ?? -Infinity) < sent)
          failing.set(origin, performance.now() + LAST_FOR_MS);
        slow.abort(new Slow("No answer."));
      }, ANSWER_MS)
    : undefined;
  try {
    const response = await fetch(address, {
      headers: rangeOf(place),
      signal: stop,
      credentials: "omit",
      cache: "no-store",
    }).catch((error: unknown) => {
      // No answer at all, or one that the page may not read: the name's fault, not the file's.
      if (!stop.aborted) failing.set(origin, performance.now() + LAST_FOR_MS);
      throw error;
    });
    clearTimeout(timer);
    answered.set(origin, performance.now());
    let last = performance.now();
    timer = setInterval(() => {
      if (performance.now() - last > STALL_MS)
        slow.abort(new Slow("The bytes stopped coming."));
    }, STALL_MS / 4);
    return await partOf(response, place.size, () => {
      // A name whose connections are all busy with long bodies is answering: the requests queued behind them must not mark it.
      last = performance.now();
      answered.set(origin, last);
    });
  } catch (error) {
    throw slow.signal.aborted && !signal?.aborted ? slow.signal.reason : error;
  } finally {
    clearInterval(timer);
  }
}

/** The names that failed a moment ago last, the others as they were. */
function inOrder(addresses: readonly string[]): readonly string[] {
  const now = performance.now();
  const failed = (address: string) =>
    (failing.get(new URL(address).origin) ?? 0) > now;
  return failing.size === 0
    ? addresses
    : [
        ...addresses.filter((address) => !failed(address)),
        ...addresses.filter(failed),
      ];
}
