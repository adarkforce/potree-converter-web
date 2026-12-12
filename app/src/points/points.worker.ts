/** Unpacks nodes of Potree octrees. */
import { WrongContent } from "../net/range.js";
import { restore } from "./compact.js";
import type { Frame } from "./frame.js";
import { buffersOf, warmDecoder, withDecoder, type Packed } from "./decoder.js";
import type { Layout } from "./attributeLayout.js";

export type DecodeRequest =
  | {
      readonly bytes: ArrayBuffer;
      readonly points: number;
      readonly frame: Frame;
      readonly words?: boolean;
    }
  | { readonly layout: Layout; readonly forWebGL: boolean };
export type DecodeResult =
  | { readonly packed: Packed }
  | {
      readonly error: string;
      /** It was a WrongContent. */ readonly wrong: boolean;
    };

const page = self as unknown as {
  onmessage: ((event: MessageEvent<DecodeRequest>) => void) | null;
  postMessage(message: DecodeResult, transfer: Transferable[]): void;
};
/** The same for all nodes of a cloud. It comes first. */
let settings: Extract<DecodeRequest, { layout: unknown }>;
// While the worker waits for its first node, not after the node has come.
warmDecoder();

page.onmessage = async ({ data }) => {
  if ("layout" in data) {
    settings = data;
    return;
  }
  try {
    const { layout, forWebGL } = settings;
    const bytes = new Uint8Array(data.bytes);
    const points = layout.meshopt
      ? await restore(bytes, data.points, layout.allBytes)
      : bytes;
    if (!points) throw new WrongContent("A node cannot be decoded.");
    const packed = await withDecoder((decoder) =>
      decoder.packPotree(
        points,
        data.points,
        layout,
        data.frame,
        forWebGL && !data.words,
      ),
    );
    page.postMessage({ packed }, buffersOf(packed));
  } catch (error) {
    page.postMessage(
      { error: String(error), wrong: error instanceof WrongContent },
      [],
    );
  }
};
