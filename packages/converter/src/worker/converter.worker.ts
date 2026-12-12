/**
 * One worker converts one file. PotreeConverter is a program that ends after one
 * run: it keeps static state, which a second conversion would find.
 */
import { ConverterError } from "../errors.js";
import { openStorage } from "../storage/opfs.js";
import { sweep } from "../storage/staging.js";
import { convert, InMemoryConversionError } from "./convert.js";
import type { ConvertRequest, WorkerMessage } from "./messages.js";

const post = (message: WorkerMessage) => self.postMessage(message);

self.onmessage = async (event: MessageEvent<ConvertRequest>) => {
  try {
    const storage = await openStorage();
    // Housekeeping never fails a conversion.
    await sweep(storage).catch((error: unknown) =>
      post({
        type: "log",
        message: `Storage clean-up skipped: ${String(error)}`,
      }),
    );
    post({ type: "done", ...(await convert(event.data, storage, post)) });
  } catch (error) {
    post({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
      code: error instanceof ConverterError ? error.code : "conversion-failed",
      retryOutOfCore: error instanceof InMemoryConversionError,
    });
  }
};
