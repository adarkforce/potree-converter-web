import type { SupportCode } from "./errors.js";

/** Whether the page can convert. When not, `code` is for programs and `reason` a sentence in English for the person. */
export type Support =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: SupportCode; readonly reason: string };

type Unsupported = Extract<Support, { ok: false }>;

const PROBE = "nested-probe.js";
const PROBE_TIMEOUT_MS = 5_000;

/** Whether this page can run the converter, and what to tell the person if not. */
export async function checkSupport(wasmUrl: string): Promise<Support> {
  const missing = missingFeature();
  if (missing) return missing;
  if (!(await isServed(`${wasmUrl}${PROBE}`))) {
    return {
      ok: false,
      code: "wasm-not-found",
      reason: `The converter's files are not at ${wasmUrl}. Copy the package's wasm directory there, or set the wasmUrl option.`,
    };
  }
  if (!(await supportsNestedWorkers(wasmUrl))) {
    return {
      ok: false,
      code: "no-nested-workers",
      reason:
        "This browser cannot start workers from a worker, which the converter's threads need. Open the page in Chrome, Edge or Firefox.",
    };
  }
  try {
    await navigator.storage.getDirectory();
  } catch {
    return {
      ok: false,
      code: "file-storage-blocked",
      reason:
        "This browser blocks its private file storage here, as some do in private windows. Open the page in a normal window.",
    };
  }
  return { ok: true };
}

/** Exported for its tests, which run where none of these exist. */
export function missingFeature(): Unsupported | null {
  if (!globalThis.isSecureContext)
    return {
      ok: false,
      code: "insecure-context",
      reason: "The converter needs a secure page (https or localhost).",
    };
  if (!globalThis.crossOriginIsolated) {
    const reason =
      "This page is not cross-origin isolated, so the converter's threads cannot share memory. Serve it with the COOP and COEP headers.";
    return { ok: false, code: "not-cross-origin-isolated", reason };
  }
  if (
    typeof navigator.storage?.getDirectory !== "function" ||
    !navigator.locks
  ) {
    return {
      ok: false,
      code: "no-file-storage",
      reason:
        "This browser has no private file storage (OPFS), where the converter keeps the octree.",
    };
  }
  return null;
}

/** A server that answers any address with its home page counts as missing. */
async function isServed(url: string): Promise<boolean> {
  try {
    const response = await fetch(url);
    return (
      response.ok &&
      (response.headers.get("Content-Type") ?? "").includes("javascript")
    );
  } catch {
    return false;
  }
}

/** One probe per wasm directory for the life of the page: its answer does not change. */
const nestedWorkers = new Map<string, Promise<boolean>>();

/** Some embedded browsers cannot start a worker from a worker: the converter would then wait for its threads forever. */
function supportsNestedWorkers(wasmUrl: string): Promise<boolean> {
  const known = nestedWorkers.get(wasmUrl);
  if (known) return known;
  const probe = new Promise<boolean>((resolve) => {
    const outer = new Worker(/* @vite-ignore */ `${wasmUrl}${PROBE}`, {
      name: "outer",
    });
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      outer.terminate();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS);
    outer.onmessage = (event) => finish(event.data === true);
    outer.onerror = (event) => {
      event.preventDefault();
      finish(false);
    };
  });
  nestedWorkers.set(wasmUrl, probe);
  return probe;
}
