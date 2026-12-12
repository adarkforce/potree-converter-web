import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { frameOf, type Frame, type Triple } from "../src/points/frame.js";
import {
  withDecoder,
  WORDS,
  WORDS_WITH_COLOUR,
  type Packed,
} from "../src/points/decoder.js";
import { layoutOf, type Attribute } from "../src/points/attributeLayout.js";

/** The decoder itself, as the page's workers have it. */
export function serveDecoder(): void {
  const wasm = readFileSync(
    new URL("../src/points/points.wasm", import.meta.url),
  );
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(wasm, { headers: { "content-type": "application/wasm" } }),
  );
}

/** Always the same numbers, from 0 to 1. */
export function randoms(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

export const attribute = (
  name: string,
  type: string,
  byteSize: number,
  range: unknown = [0, 1],
): Attribute => ({
  name,
  type: { name: type, size: 1 },
  numElements: 1,
  byteSize,
  range,
});
const MILLIMETRES = {
  scale: [0.001, 0.001, 0.001],
  offset: [0, 0, 0],
} as const;

/** In a box that begins at 0. */
export const frameIn = (side: number): Frame =>
  frameOf(
    { min: [0, 0, 0], max: [side, side, side] },
    { min: [0, 0, 0], max: [side, side, side] },
    MILLIMETRES,
  );

/** Points without attributes, in a box that begins at 0, packed by the decoder. */
export function pack(
  points: readonly Triple[],
  side: number,
  forWebGL = false,
): Promise<Packed> {
  const bytes = new Uint8Array(
    Int32Array.from(points.flat(), (value) => Math.round(value * 1000)).buffer,
  );
  return withDecoder((decoder) =>
    decoder.packPotree(
      bytes,
      points.length,
      layoutOf([attribute("position", "int32", 12)], "DEFAULT", false),
      frameIn(side),
      forWebGL,
    ),
  );
}

/** As the shaders read them. */
export function unpack(
  packed: Packed,
  { start, step }: Frame,
  coloured: boolean,
  i: number,
): {
  readonly place: number[];
  readonly other: number[];
  readonly colour: number | undefined;
} {
  if (!("words" in packed)) throw new Error("These are for WebGL.");
  const at = i * (coloured ? WORDS_WITH_COLOUR : WORDS);
  const [low, high, other, colour] = packed.words.subarray(
    at,
    at + 4,
  ) as unknown as [number, number, number, number];
  const steps = [
    low & 0x1fffff,
    ((low >>> 21) | ((high & 0x3ff) << 11)) & 0x1fffff,
    (high >>> 10) & 0x1fffff,
  ];
  return {
    place: steps.map((value, axis) => start[axis]! + value * step[axis]!),
    other: [
      other & 0xffff,
      (other >>> 16) & 0xff,
      (other >>> 24) & 0xf,
      other >>> 28,
    ],
    colour: coloured ? colour : undefined,
  };
}
