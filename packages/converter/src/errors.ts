/** Why this page cannot run the converter: `Support.code`, and the code of the error `convert` rejects with then. */
export type SupportCode =
  /** Not https or localhost. */
  | "insecure-context"
  /** No COOP and COEP headers, so the threads cannot share memory. */
  | "not-cross-origin-isolated"
  /** No origin private file system, or no Web Locks. */
  | "no-file-storage"
  /** The browser has that storage but refuses it here, as some private windows do. */
  | "file-storage-blocked"
  /** The package's wasm directory is not served at `wasmUrl`. */
  | "wasm-not-found"
  /** A worker cannot start a worker, which the converter's threads need. */
  | "no-nested-workers";

/** Why a file cannot be converted: trying again with the same file cannot help. */
export type UnsupportedFileCode =
  /** It does not begin like a LAS file: a web page, or an empty file. */
  | "not-las"
  /** A LAS version other than 1.0 to 1.4. */
  | "las-version"
  /** A point format the converter does not read. */
  | "point-format"
  /** More points than LASzip can address. */
  | "too-many-points"
  /** The file has no points. */
  | "no-points"
  /** The file ends before the points its header announces. */
  | "incomplete-file"
  /** The header or the LAZ tables contradict themselves or the file. */
  | "damaged-file"
  /** The file changed since it was chosen, or cannot be read any more. */
  | "file-unreadable"
  /** The converter itself refused the file while converting it. */
  | "file-rejected";

/** Every code an error of this package carries. */
export type ConverterErrorCode =
  | SupportCode
  | UnsupportedFileCode
  /** The browser's storage has too little room for this cloud. */
  | "not-enough-storage"
  /** `wasm: "wasm64"` was asked for where the browser has no 64-bit WebAssembly. */
  | "no-wasm64"
  /** The converter's runtime did not start, after several attempts. */
  | "did-not-start"
  /** The conversion worker could not be loaded: see the `workerUrl` option. */
  | "worker-not-loaded"
  /** The converter stopped unexpectedly: often too little memory. */
  | "converter-crashed"
  /** The conversion failed for a reason that is not the file's. */
  | "conversion-failed"
  /** An option of `convert` is not valid: thrown as `InvalidOptionError`, a RangeError. */
  | "invalid-option";

/** Every code of the type, or the compiler says which is missing: a code left out would arrive as a plain ConverterError. */
const FILE_CODES: Record<UnsupportedFileCode, true> = {
  "not-las": true,
  "las-version": true,
  "point-format": true,
  "too-many-points": true,
  "no-points": true,
  "incomplete-file": true,
  "damaged-file": true,
  "file-unreadable": true,
  "file-rejected": true,
};
const UNSUPPORTED_FILE_CODES: ReadonlySet<string> = new Set(
  Object.keys(FILE_CODES),
);

/** An error of the converter. `code` is for programs; `message` is a sentence in English for the person. */
export class ConverterError extends Error {
  override name = "ConverterError";

  constructor(
    readonly code: Exclude<ConverterErrorCode, "invalid-option">,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** The file is not a LAS/LAZ file this converter can read. The message is written for the person who chose the file. */
export class UnsupportedFileError extends ConverterError {
  override name = "UnsupportedFileError";

  constructor(
    override readonly code: UnsupportedFileCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(code, message, options);
  }
}

/**
 * An option given to `convert` is not valid. A RangeError, as the platform
 * throws for an option value it does not accept (`Intl`, `TextDecoder`).
 */
export class InvalidOptionError extends RangeError {
  override name = "InvalidOptionError";
  readonly code = "invalid-option";

  constructor(
    readonly option: string,
    message: string,
  ) {
    super(message);
  }
}

function isUnsupportedFileCode(code: string): code is UnsupportedFileCode {
  return UNSUPPORTED_FILE_CODES.has(code);
}

/** The error to throw on the page for a code and message that came from the worker. */
export function errorFor(
  code: Exclude<ConverterErrorCode, "invalid-option">,
  message: string,
): ConverterError {
  return isUnsupportedFileCode(code)
    ? new UnsupportedFileError(code, message)
    : new ConverterError(code, message);
}
