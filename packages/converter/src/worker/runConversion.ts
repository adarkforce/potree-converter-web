import { ConverterError } from "../errors.js";
import type { ConversionPhase, ConversionProgress } from "./messages.js";
import type { ConverterModule } from "./converterModule.js";

/** potree_convert_poll() while the conversion runs (POTREE_RUNNING in potree_wasm_api.h). */
const RUNNING = -1001;
const POLL_MS = 100;
const SAMPLE_MS = 2_000;
/** The converter reads or writes something within a second or two. */
const START_TIMEOUT_MS = 60_000;
/** A healthy conversion changes its memory, its input reads or the storage used every few seconds. */
const STALL_MS = 300_000;

const PHASES: readonly ConversionPhase[] = [
  "counting",
  "distributing",
  "indexing",
];
/** The converter's own work is this share of the bar; the rest is saving. */
const CONVERTER_SHARE = 0.95;

export type RunHooks = {
  /** True once the converter has read or written something. */
  hasStarted(): Promise<boolean>;
  onStarted(): void;
  onProgress(progress: ConversionProgress): void;
  /** Throws when there is no sense in going on. */
  check(): void;
  /** Anything that changes while the conversion advances. */
  activity(): string;
};

/** Turns potree_progress() (0 to 3: pass plus fraction) into a phase and an overall fraction. */
export function toProgress(value: number): ConversionProgress {
  const bounded = Math.min(Math.max(value, 0), PHASES.length);
  const phase = PHASES[
    Math.min(Math.floor(bounded), PHASES.length - 1)
  ] as ConversionPhase;
  return { phase, progress: (bounded / PHASES.length) * CONVERTER_SHARE };
}

/**
 * Runs the conversion on the converter's own thread and resolves with its
 * status. This thread stays free meanwhile: it serves the input reads and lets
 * the module start threads. Rejects when the converter never starts or stops
 * advancing; the caller then throws the whole worker away.
 */
export async function runConversion(
  module: ConverterModule,
  settingsJson: string,
  hooks: RunHooks,
): Promise<number> {
  const start = module.cwrap("potree_convert_start", "number", ["string"]) as (
    json: string,
  ) => number;
  const poll = module.cwrap(
    "potree_convert_poll",
    "number",
    [],
  ) as () => number;
  const progress = module.cwrap(
    "potree_progress",
    "number",
    [],
  ) as () => number;
  if (start(settingsJson) !== 0)
    throw new Error("The converter could not start.");

  const startedAt = performance.now();
  let started = false;
  let lastSample = 0;
  let lastMark = "";
  let lastChange = startedAt;
  let lastProgress = -1;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const status = poll();
    hooks.check();
    if (status !== RUNNING) {
      if (!started) hooks.onStarted();
      return status;
    }
    const now = performance.now();
    if (!started) {
      if (await hooks.hasStarted()) {
        started = true;
        lastChange = now;
        hooks.onStarted();
      } else if (now - startedAt > START_TIMEOUT_MS) {
        throw new ConverterError(
          "did-not-start",
          "The converter did not start. Reload the page and try again.",
        );
      }
      continue;
    }
    const value = progress();
    if (value !== lastProgress) {
      lastProgress = value;
      hooks.onProgress(toProgress(value));
    }
    if (now - lastSample < SAMPLE_MS) continue;
    lastSample = now;
    const usage = await navigator.storage.estimate().then(
      (estimate) => estimate.usage ?? 0,
      () => 0,
    );
    const mark = `${value}|${hooks.activity()}|${usage}`;
    if (mark !== lastMark) {
      lastMark = mark;
      lastChange = now;
    } else if (now - lastChange > STALL_MS) {
      throw new Error(
        `The conversion stopped advancing for ${STALL_MS / 60_000} minutes and was given up.`,
      );
    }
  }
}
