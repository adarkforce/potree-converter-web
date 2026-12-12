import * as THREE from "three";
import { PointDiscs } from "../appearance/pointDiscs.js";
import type { GpuRenderer } from "../gpu/gpuRenderer.js";
import type { DrawnTable } from "../gpu/drawnTable.js";
import type { OpenCloud } from "../openCloud.js";
import {
  pickPoint,
  SAME_SURFACE,
  TOLERANCE_PX,
  type Picked,
} from "./pickPoint.js";

/** What the viewer lends to the picker: the cloud that is shown and the GPU, as they are at each call. */
type PickerView = {
  readonly camera: THREE.PerspectiveCamera;
  readonly canvas: HTMLCanvasElement;
  open(): OpenCloud | null;
  gpu(): GpuRenderer | null;
  /** The nodes that the GPU is to pick among, or null for those drawn last. */
  table(): DrawnTable | null;
  pixelRatio(): number;
  /** Where the cursor points: the viewer's own, which the tests slow down. */
  ask(clientX: number, clientY: number): Promise<Picked | null>;
};

/** The point under the cursor, for measuring and for turning around it. */
export class CloudPicker {
  constructor(private readonly view: PickerView) {}

  isOverCloud(clientX: number, clientY: number): boolean {
    const open = this.view.open();
    return (
      open !== null &&
      this.rayAt(
        clientX,
        clientY,
        this.view.canvas.getBoundingClientRect(),
      ).intersectsBox(open.extent)
    );
  }

  /** The point under the cursor where its file has it: for measuring. */
  async pick(clientX: number, clientY: number): Promise<THREE.Vector3 | null> {
    const shown = this.view.open();
    const picked = await this.view.ask(clientX, clientY);
    if (!shown || !picked || shown !== this.view.open()) return null;
    const point = await shown.exact(picked);
    return shown === this.view.open() ? point : null;
  }

  /** Where the point under the cursor is drawn. */
  async pickDrawn(
    clientX: number,
    clientY: number,
  ): Promise<THREE.Vector3 | null> {
    const shown = this.view.open();
    const picked = await this.view.ask(clientX, clientY);
    return shown === this.view.open() ? (picked?.point ?? null) : null;
  }

  private rayAt(clientX: number, clientY: number, bounds: DOMRect): THREE.Ray {
    const pointer = new THREE.Vector2(
      ((clientX - bounds.left) / bounds.width) * 2 - 1,
      1 - ((clientY - bounds.top) / bounds.height) * 2,
    );
    this.view.camera.updateMatrixWorld();
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(pointer, this.view.camera);
    return raycaster.ray;
  }

  private discsOf({ cloud, spacing }: OpenCloud, bounds: DOMRect): PointDiscs {
    const { size, minSize, maxSize } = cloud.material;
    return new PointDiscs({
      camera: this.view.camera,
      height: bounds.height,
      pixelRatio: this.view.pixelRatio(),
      spacing,
      size,
      minSize,
      maxSize,
    });
  }

  async ask(clientX: number, clientY: number): Promise<Picked | null> {
    const open = this.view.open();
    if (!open) return null;
    const { camera, canvas } = this.view;
    const bounds = canvas.getBoundingClientRect();
    const { size } = open.cloud.material;
    const discs = this.discsOf(open, bounds);
    const ray = this.rayAt(clientX, clientY, bounds);
    const { onGpu } = open;
    const gpu = this.view.gpu();
    if (!gpu || !onGpu) return pickPoint(open, ray, discs);
    return gpu.pick(
      camera,
      {
        direction: ray.direction.toArray(),
        tolerance: TOLERANCE_PX * discs.pixelAtOne,
        pointSize: size,
        leastRadius: discs.minRadiusAtOne,
        mostRadius: discs.maxRadiusAtOne,
        sameSurface: SAME_SURFACE,
      },
      onGpu.points,
      this.view.table(),
    );
  }

  /**
   * Where the point under the cursor is, from the samples of the nodes that the page holds while the points are on the GPU:
   * coarser, and on the page's thread, which only reads them. The ray and the discs are those of now; the search over the
   * samples runs only when the returned function is called, and finds nothing if another cloud is open by then.
   * Null without a GPU, where `ask` is that already.
   */
  samplesAt(
    clientX: number,
    clientY: number,
  ): (() => THREE.Vector3 | null) | null {
    const open = this.view.open();
    if (!open?.onGpu || !this.view.gpu()) return null;
    const bounds = this.view.canvas.getBoundingClientRect();
    const ray = this.rayAt(clientX, clientY, bounds);
    const discs = this.discsOf(open, bounds);
    return () =>
      this.view.open() === open
        ? (pickPoint(open, ray, discs)?.point ?? null)
        : null;
  }
}
