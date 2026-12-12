import {
  PotreeConverter,
  type Conversion,
  type ConversionPhase,
} from "potree-converter-web";
import { download, nameOf, requestFile } from "./download.js";
import { KeepAwake } from "./keepAwake.js";
import { remember, type Version } from "./links.js";
import { downloadSample, type Sample } from "../samples.js";
import type { JobList } from "../ui/jobList.js";

const PHASES: Readonly<Record<ConversionPhase, string>> = {
  counting: "Reading the file",
  distributing: "Sorting the points",
  indexing: "Building the levels of detail",
  saving: "Saving on this computer",
};

export type Converted = {
  readonly octree: Conversion;
  /** How long this conversion took; null when the octree was already there. */
  readonly milliseconds: number | null;
};

type Source = {
  readonly file: File;
  /** Called when the file is not needed any more. */ remove?(): Promise<void>;
};
type Open = (
  signal: AbortSignal,
  report: (fraction: number | null) => void,
) => Promise<Source>;

/** Runs the conversions asked for, one after the other, each with its line in the list. */
export class Conversions {
  private readonly converter = new PotreeConverter({
    wasmUrl: __WASM_URL__,
    onLog: (line) => console.debug(line),
  });
  private readonly keepAwake = new KeepAwake();
  private readonly pageTitle = document.title;
  private running = 0;
  private lastEnded = 0;

  constructor(private readonly jobs: JobList) {
    window.addEventListener("beforeunload", (event) => {
      if (this.running > 0) event.preventDefault();
    });
  }

  checkSupport(): ReturnType<PotreeConverter["checkSupport"]> {
    return this.converter.checkSupport();
  }

  convertFile(file: File): Promise<Converted | null> {
    return this.run(file.name, async () => ({ file }));
  }

  convertSample(sample: Sample): Promise<Converted | null> {
    return this.run(sample.title, async (signal, report) => ({
      file: await downloadSample(sample, signal, report),
    }));
  }

  /** A file on the web. It is kept on this device only while it is being converted. */
  async convertLink(address: string): Promise<Converted | null> {
    let version: Version | null = null;
    const converted = await this.run(
      nameOf(address),
      async (signal, report) => {
        const answer = await requestFile(address, signal);
        version = answer.version;
        return download(answer, signal, report);
      },
    );
    if (converted && version) remember(address, version, converted.octree.id);
    return converted;
  }

  /** Resolves with null when the person cancelled or the conversion failed, which its line then explains. */
  private async run(name: string, open: Open): Promise<Converted | null> {
    const abort = new AbortController();
    const job = this.jobs.add(name, () => abort.abort());
    this.setRunning(this.running + 1);
    let source: Source | null = null;
    try {
      source = await open(abort.signal, (fraction) =>
        job.show("Downloading", fraction),
      );
      job.show("Getting ready", null);
      const asked = performance.now();
      const octree = await this.converter.convert(source.file, {
        signal: abort.signal,
        onProgress: ({ phase, progress }) => {
          job.show(PHASES[phase], progress);
          document.title = `${Math.round(progress * 100)}% ${name}`;
        },
      });
      job.remove();
      // Conversions wait for each other: the time spent in the queue is not this one's.
      const milliseconds = performance.now() - Math.max(asked, this.lastEnded);
      return { octree, milliseconds: octree.cached ? null : milliseconds };
    } catch (error) {
      if (abort.signal.aborted) job.remove();
      else job.fail(error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      this.lastEnded = performance.now();
      await source?.remove?.();
      document.title = this.pageTitle;
      this.setRunning(this.running - 1);
    }
  }

  private setRunning(count: number): void {
    this.running = count;
    this.keepAwake.set(count > 0);
  }
}
