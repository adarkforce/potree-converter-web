import type { Page } from "@playwright/test";
import { test as base } from "../engine.js";

type Result = {
  readonly error?: string;
  readonly name?: string;
  readonly ms: number;
  readonly id: string;
  readonly points: number;
  readonly sourcePoints: number;
  readonly cached: boolean;
  readonly files: readonly { readonly path: string; readonly size: number }[];
};
type Comparison = Result & {
  readonly identical: boolean;
  readonly expected: number;
  readonly actual: number;
  readonly firstDifference: readonly string[] | null;
};

/** What e2e/harness/page.js puts on the window. */
type Harness = {
  // The library itself, loaded as plain ES modules.
  readonly library: typeof import("potree-converter-web");
  readonly converter: import("potree-converter-web").PotreeConverter;
  readonly log: string[];
  convert(file: File, options?: object): Promise<Result>;
  convertAndCompare(
    file: Blob,
    source: ArrayBuffer,
    options?: object,
  ): Promise<Comparison>;
  fetchFile(url: string, name?: string): Promise<File>;
  makeLas(options: {
    points: number;
    seed?: number;
    size?: readonly number[];
    box?: number;
    corner?: number;
  }): ArrayBuffer;
  lasFromPoints(
    points: readonly (readonly number[])[],
    offset?: readonly number[],
    scale?: number | readonly number[],
  ): ArrayBuffer;
  withWaveforms(las: ArrayBuffer, format: 4 | 5): ArrayBuffer;
  withExtraBytes(
    las: ArrayBuffer,
    options: {
      bytes: number;
      described: readonly { name: string; type: number; options?: number }[];
      write(view: DataView, at: number, point: number): void;
    },
  ): ArrayBuffer;
  /** The sum over the octree's points of the first value of each attribute. */
  octreeSums(id: string, names: readonly string[]): Promise<number[]>;
  /** Each point as one row: its place in steps of the file's grid, and then the attributes. */
  lasRows(las: ArrayBuffer): string[];
  octreeValues(id: string, names: readonly string[]): Promise<number[][]>;
  octreeSpacing(id: string): Promise<{
    levels: number;
    inner: number;
    close: number;
    uncovered: number;
  }>;
  storedPaths(): Promise<string[]>;
};

declare global {
  // eslint-disable-next-line no-var
  var harness: Harness;
}

/** A page with the library loaded and empty storage. */
export const test = base.extend<{ lab: Page }>({
  lab: async ({ page }, use) => {
    await page.goto("/e2e/harness/index.html");
    await page.waitForSelector("html[data-ready]");
    await use(page);
  },
});
export { expect } from "@playwright/test";
