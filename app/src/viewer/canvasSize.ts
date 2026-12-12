import type * as THREE from "three";
import type { GpuRenderer } from "./gpu/gpuRenderer.js";
import type { Limits } from "./device.js";

const MAX_PIXEL_RATIO = 2;

/** What the viewer lends to the size: where the picture goes, and what is known of the device at each call. */
export type SizeView = {
  readonly host: HTMLElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  limits(): Limits;
  gpu(): GpuRenderer | null;
  /** The factor on the pixel ratio while the camera moves. */
  resolution(): number;
  moving(): boolean;
  /** The picture has another size: it has to be drawn again. */
  resized(): void;
};

/** The size of the canvases, and how many pixels each CSS pixel has. */
export class CanvasSize {
  constructor(private readonly view: SizeView) {}

  /** The window may move to a screen with another density, or the page may be zoomed. */
  follow(): void {
    this.resize();
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
      "change",
      () => this.follow(),
      { once: true },
    );
  }

  resize(): void {
    const { host, renderer, camera } = this.view;
    const { clientWidth, clientHeight } = host;
    if (clientWidth === 0 || clientHeight === 0) return;
    renderer.setPixelRatio(this.pixelRatio());
    renderer.setSize(clientWidth, clientHeight);
    this.view
      .gpu()
      ?.resize(renderer.domElement.width, renderer.domElement.height);
    camera.aspect = clientWidth / clientHeight;
    camera.updateProjectionMatrix();
    this.view.resized();
  }

  /** The picture is only coarser, on devices that need it, while it changes anyway. */
  adjust(): void {
    if (
      Math.abs(this.pixelRatio() / this.view.renderer.getPixelRatio() - 1) >
      0.01
    )
      this.resize();
  }

  pixelRatio(): number {
    const { clientWidth, clientHeight } = this.view.host;
    const full = Math.min(
      devicePixelRatio,
      MAX_PIXEL_RATIO,
      Math.sqrt(this.view.limits().pixels / (clientWidth * clientHeight)),
    );
    return this.view.moving() ? full * this.view.resolution() : full;
  }
}
