import {
  checkOptions,
  namedSource,
  type CheckedOptions,
  type ConvertOptions,
} from "./convertOptions.js";
import { ConverterError, errorFor, type ConverterErrorCode } from "./errors.js";
import type { StoredOctree } from "./storage/catalog.js";
import { openStorage } from "./storage/opfs.js";
import { sweep } from "./storage/staging.js";
import { checkSupport, type Support } from "./support.js";
import type { ConvertRequest, WorkerMessage } from "./worker/messages.js";

export type PotreeConverterOptions = {
  /**
   * Where the package's `wasm/` directory is served, on the page's own origin.
   * The file names must stay as they are: the converter's threads load them by
   * name. Default: next to this module, which suits a page without a bundler.
   */
  readonly wasmUrl?: string | URL;
  /**
   * The conversion worker, for bundlers that do not find it by themselves
   * (esbuild): `potree-converter-web/worker`, built into one module file.
   */
  readonly workerUrl?: string | URL;
  /** Receives the converter's log, line by line. */
  readonly onLog?: (message: string) => void;
};

export type Conversion = StoredOctree & {
  /** True when the file had already been converted on this device. */
  readonly cached: boolean;
};

/** Silence that means the runtime is stuck while it starts, once downloaded. Longer at each attempt, for slow computers. */
const START_SILENCE_MS = 10_000;
const MAX_STARTS = 4;

type Outcome =
  | { readonly kind: "done"; readonly conversion: Conversion }
  | {
      readonly kind: "failed";
      readonly message: string;
      readonly code: Exclude<ConverterErrorCode, "invalid-option">;
      readonly retryOutOfCore: boolean;
    }
  | { readonly kind: "stuck" };

/** Converts LAS and LAZ files to Potree 2 octrees in the browser. Conversions run one at a time. */
export class PotreeConverter {
  private readonly log: (message: string) => void;
  private previousConversion: Promise<unknown> = Promise.resolve();

  /** Touches nothing of the browser, so it can also run while a server renders the page. */
  constructor(private readonly options: PotreeConverterOptions = {}) {
    this.log = options.onLog ?? (() => {});
  }

  private get wasmUrl(): string {
    const { href } = new URL(
      this.options.wasmUrl ?? defaultWasmUrl(),
      globalThis.location?.href,
    );
    return href.endsWith("/") ? href : `${href}/`;
  }

  /** Whether this page can convert at all, with a reason to show when it cannot. */
  checkSupport(): Promise<Support> {
    return checkSupport(this.wasmUrl);
  }

  /**
   * Converts `source`, a File or a Blob, or returns the stored octree when the
   * same bytes were converted before with the same encoding and coordinateStep.
   * Rejects at once with InvalidOptionError (a RangeError) for an option that is
   * not valid; then with UnsupportedFileError when the file cannot be converted,
   * with the signal's reason when aborted, and with a ConverterError otherwise.
   */
  convert(source: Blob, options: ConvertOptions = {}): Promise<Conversion> {
    let file: File;
    let checked: CheckedOptions;
    try {
      checked = checkOptions(options);
      file = namedSource(source, options.name);
    } catch (error) {
      return Promise.reject(error);
    }
    const conversion = this.previousConversion.then(() =>
      this.run(file, checked, options),
    );
    this.previousConversion = conversion.catch(() => {});
    return options.signal ? orAborted(conversion, options.signal) : conversion;
  }

  private async run(
    file: File,
    checked: CheckedOptions,
    options: ConvertOptions,
  ): Promise<Conversion> {
    options.signal?.throwIfAborted();
    const support = await this.checkSupport();
    if (!support.ok) throw new ConverterError(support.code, support.reason);

    let { outOfCore } = checked;
    for (let start = 1; ;) {
      options.signal?.throwIfAborted();
      const request: ConvertRequest = {
        ...checked,
        file,
        wasmUrl: this.wasmUrl,
        outOfCore,
      };
      const outcome = await this.runWorker(
        request,
        options,
        START_SILENCE_MS * start,
      );
      if (outcome.kind === "done") return outcome.conversion;
      if (outcome.kind === "stuck") {
        if (++start > MAX_STARTS)
          throw new ConverterError(
            "did-not-start",
            "The converter did not start. Reload the page and try again.",
          );
        this.log(
          `The converter did not start: trying again (${start} of ${MAX_STARTS}).`,
        );
      } else if (outcome.retryOutOfCore && !outOfCore) {
        this.log(
          `${outcome.message} Trying again with the output streamed to storage.`,
        );
        outOfCore = true;
      } else {
        throw errorFor(outcome.code, outcome.message);
      }
    }
  }

  /** One conversion in a worker of its own, which is thrown away afterwards. */
  private runWorker(
    request: ConvertRequest,
    { signal, onProgress }: ConvertOptions,
    patienceMs: number,
  ): Promise<Outcome> {
    const { workerUrl } = this.options;
    // Bundlers recognise exactly this expression, so it cannot share a line with the option.
    const worker = workerUrl
      ? new Worker(/* @vite-ignore */ workerUrl, { type: "module" })
      : new Worker(new URL("./worker/converter.worker.js", import.meta.url), {
          type: "module",
        });
    return new Promise<Outcome>((resolve, reject) => {
      let silence: ReturnType<typeof setTimeout> | undefined;
      const stop = () => {
        clearTimeout(silence);
        signal?.removeEventListener("abort", onAbort);
        worker.terminate();
      };
      // A worker that was killed could not clean up after itself.
      const cleanUp = () =>
        void openStorage()
          .then(sweep)
          .catch(() => {});
      const settle = (outcome: Outcome) => {
        stop();
        if (outcome.kind !== "done") cleanUp();
        resolve(outcome);
      };
      const onAbort = () => {
        stop();
        cleanUp();
        reject(signal?.reason);
      };
      const expectSignOfLife = () => {
        clearTimeout(silence);
        silence = setTimeout(() => settle({ kind: "stuck" }), patienceMs);
      };
      signal?.addEventListener("abort", onAbort);

      worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
        switch (data.type) {
          case "log":
            this.log(data.message);
            if (silence !== undefined) expectSignOfLife();
            return;
          case "starting":
            expectSignOfLife();
            return;
          case "running":
            clearTimeout(silence);
            silence = undefined;
            return;
          case "progress":
            onProgress?.(data.progress);
            return;
          case "done":
            settle({
              kind: "done",
              conversion: { ...data.octree, cached: data.cached },
            });
            return;
          case "error":
            settle({ kind: "failed", ...data });
        }
      };
      worker.onerror = (event) => {
        event.preventDefault();
        if (event.message) this.log(`The converter crashed: ${event.message}`);
        settle(
          event.message
            ? {
                kind: "failed",
                code: "converter-crashed",
                message:
                  "The converter stopped unexpectedly. The file may be damaged, or too large for the memory of this device.",
                retryOutOfCore: true,
              }
            : {
                kind: "failed",
                code: "worker-not-loaded",
                message:
                  "The converter's worker could not be loaded. If your bundler does not copy it, set the workerUrl option.",
                retryOutOfCore: false,
              },
        );
      };
      worker.postMessage(request);
    });
  }
}

/**
 * The wasm directory beside this module's own, for pages without a bundler. Not
 * written with `new URL`: bundlers resolve that, and fail, even when wasmUrl is given.
 */
function defaultWasmUrl(): string {
  return import.meta.url.replace(/[^/]*\/[^/]*$/, "wasm/");
}

/** Rejects as soon as `signal` aborts, even while `task` waits for its turn. */
function orAborted<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    task
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}
