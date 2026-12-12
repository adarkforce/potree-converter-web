/** Where a part of a file is, in bytes. Bigint where it comes from a hierarchy record, which can hold more than a number does; a COPC file's are numbers. */
export type Place<N extends number | bigint = bigint> = {
  readonly offset: N;
  readonly size: N;
};

/** The server has answered, and not with what should be there: the fault of this part of a cloud, not of the others. */
export class WrongContent extends Error {}

/** Too slow, or too many at once: the server may well have it. */
const PASSING: ReadonlySet<number> = new Set([408, 429]);

/** What a server goes on answering: not found, gone, or not for everybody. */
const REFUSALS: ReadonlySet<number> = new Set([401, 403, 404, 410]);

export const isRefusal = (status: number): boolean => REFUSALS.has(status);

/** The header that asks for exactly the bytes of a place. */
export function rangeOf(place: Place<number | bigint>): { Range: string } {
  const offset = BigInt(place.offset);
  return { Range: `bytes=${offset}-${offset + BigInt(place.size) - 1n}` };
}

/** The bytes of an answer to a Range request, which has to bring all of them. `progress`: called each time some come. */
export async function partOf(
  response: Response,
  size: number,
  progress?: () => void,
): Promise<ArrayBuffer> {
  const { status } = response;
  if (status !== 206) {
    void response.body?.cancel();
    const says = `The answer is ${status}.`;
    throw status < 500 && !PASSING.has(status)
      ? new WrongContent(says)
      : new Error(says);
  }
  // Without someone to tell, the browser joins the body: no work in this thread for each piece.
  if (!progress || !response.body)
    return sized(await response.arrayBuffer(), size);
  // Straight into the bytes that are returned: no list of pieces to join.
  const bytes = new Uint8Array(size);
  const reader = response.body.getReader();
  let at = 0;
  for (
    let piece = await reader.read();
    !piece.done;
    piece = await reader.read()
  ) {
    progress();
    if (at + piece.value.length > size) {
      void reader.cancel();
      throw new WrongContent(`More than ${size} bytes came.`);
    }
    bytes.set(piece.value, at);
    at += piece.value.length;
  }
  return sized(bytes.buffer, size, at);
}

function sized(
  bytes: ArrayBuffer,
  size: number,
  came = bytes.byteLength,
): ArrayBuffer {
  if (came !== size)
    throw new WrongContent(`${came} bytes came instead of ${size}.`);
  return bytes;
}
