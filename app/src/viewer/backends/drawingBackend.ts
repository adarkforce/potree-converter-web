import type * as THREE from "three";
import {
  gpuLimitsOf,
  halved,
  limitsOf,
  thisDevice,
  type Limits,
} from "../device.js";
import { GpuRenderer } from "../gpu/gpuRenderer.js";
import { UnreadableOctree, type OctreeFiles } from "../octreeFiles.js";
import type { Quality } from "../quality.js";

export const BACKGROUND = 0x15171b;
/** Browsers give the GPU back within a second, or not at all. */
const CONTEXT_WAIT_MS = 4000;

/** WebGPU where there is one, unless the page's address says otherwise. */
export async function chooseGpu(): Promise<GpuRenderer | null> {
  const asked = new URLSearchParams(location.search).get("renderer");
  return asked === "webgl"
    ? null
    : await GpuRenderer.create().catch(() => null);
}

export function limitsFor(gpu: GpuRenderer | null): Limits {
  return gpu ? gpuLimitsOf(thisDevice()) : limitsOf(thisDevice());
}

/** What the viewer lends to the way of drawing, which it takes back when the GPU or the context is lost. */
type BackendHost<S extends { readonly files: OctreeFiles }> = {
  readonly renderer: THREE.WebGLRenderer;
  readonly quality: Quality;
  shown(): S | null;
  clear(): void;
  resize(): void;
  /** Opens the files again. Null or undefined when something else was opened in the meantime. */
  load(files: OctreeFiles): Promise<unknown>;
  closeAsUnreadable(reason: UnreadableOctree): void;
  /** After the same cloud has been read again, in place of `before`. */
  restored(before: S | null): void;
};

/**
 * What draws, and what happens when it gives up: WebGPU, then WebGPU with half of everything, then WebGL.
 * And the WebGL context, which the browser can take away, and give back.
 */
export class DrawingBackend<S extends { readonly files: OctreeFiles }> {
  /** What was shown when the GPU gave up, until it is back. */
  interrupted: S | null = null;
  /** An octree is being opened, and takes the place of what is shown. */
  expecting = false;
  /** Done when there is something to draw with again. */
  replacing: Promise<void> = Promise.resolve();
  /** Whether the marks have to be drawn: without a GPU, the canvas may have been filled, and would hide the GPU's. */
  marked = false;
  private contextTimer: ReturnType<typeof setTimeout> | undefined;
  /** The GPU gave up while the page was in use. From a hidden page, systems take it as a habit. */
  private strained = false;
  private gpuHasFailed = false;

  constructor(
    private readonly host: BackendHost<S>,
    public gpu: GpuRenderer | null,
    public limits: Limits,
  ) {}

  drawWith(gpu: GpuRenderer | null): void {
    this.gpu = gpu;
    this.host.renderer.setClearColor(BACKGROUND, gpu ? 0 : 1);
    this.marked = true;
    if (!gpu) return;
    gpu.canvas.className = "gpu";
    gpu.canvas.setAttribute("aria-hidden", "true");
    this.host.renderer.domElement.before(gpu.canvas);
    void gpu.lost.then(async () => {
      this.replacing = this.replaceGpu();
      await this.replacing;
      // What has been opened in the meantime opens by itself with the new one.
      if (!this.interrupted) return;
      if (this.canDraw) await this.readAgain(this.interrupted.files);
      else this.waitForContext();
    });
  }

  /** The GPU has lost everything: for lack of memory, or because the page was hidden. */
  interrupt(): void {
    if (this.gpu) return; // it only had the marks
    this.strained = document.visibilityState === "visible";
    // Both can be lost at once: what was shown is known already then.
    this.interrupted = this.expecting
      ? null
      : (this.host.shown() ?? this.interrupted);
    this.host.clear();
    this.waitForContext();
  }

  /** The same cloud is read again, seen from where the camera is, and with half of everything if it was too much. */
  async startAgain(): Promise<void> {
    this.host.renderer.setClearColor(BACKGROUND, this.gpu ? 0 : 1);
    if (this.gpu) return this.host.resize();
    if (this.strained) this.limits = halved(this.limits);
    this.host.quality.limit(this.limits.points);
    this.host.resize();
    if (this.interrupted) await this.readAgain(this.interrupted.files);
  }

  /** WebGPU has failed. Once, it is tried again with half of everything. Then WebGL has to do. */
  private async replaceGpu(): Promise<void> {
    const again = !this.gpuHasFailed;
    this.gpuHasFailed = true;
    this.interrupted = this.expecting ? null : this.host.shown();
    this.host.clear();
    this.drawWith(null);
    const gpu = again ? await GpuRenderer.create().catch(() => null) : null;
    this.limits = gpu ? halved(this.limits) : limitsOf(thisDevice());
    this.drawWith(gpu);
    this.host.quality.limit(this.limits.points);
    this.host.resize();
  }

  private get canDraw(): boolean {
    return (
      this.gpu !== null || !this.host.renderer.getContext().isContextLost()
    );
  }

  private waitForContext(): void {
    clearTimeout(this.contextTimer);
    this.contextTimer = setTimeout(() => {
      if (
        (this.interrupted || this.expecting || this.host.shown()) &&
        !this.canDraw
      )
        this.host.closeAsUnreadable(
          new UnreadableOctree(
            "The GPU has stopped drawing. Reload the page to go on.",
          ),
        );
    }, CONTEXT_WAIT_MS);
  }

  private async readAgain(files: OctreeFiles): Promise<void> {
    const before = this.interrupted;
    const open = await this.host
      .load(files)
      .catch(() =>
        this.host.closeAsUnreadable(
          new UnreadableOctree("This cloud cannot be read any more."),
        ),
      );
    if (!open || !this.host.shown()) return;
    this.host.restored(before);
  }
}
