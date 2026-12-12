import type * as THREE from "three";
import { BACKGROUND } from "../backends/drawingBackend.js";
import {
  ELEVATION_STOPS,
  INTENSITY_STOPS,
  paletteOf,
  type ColourMode,
} from "../appearance/colours.js";
import type { OpenCloud } from "../openCloud.js";
import { GpuPace } from "./gpuPace.js";
import type { GpuRenderer } from "./gpuRenderer.js";
import type { DrawnTable } from "./drawnTable.js";

/** While nodes arrive and the camera rests, the picture is drawn again only so often. */
const ARRIVALS_MS = 100;
/** And the GPU works at most this share of the time, whatever a picture costs it: battery, heat, and the page's own frames. */
const REST_SHARE = 1 / 3;
/** While moving, one frame in so many is given to the GPU alone, so that its time can be measured: when frames overlap, none is. */
const MEASURE_EVERY = 30;
/** Of a point, in pixels: potree-core's usual limit. */
const MOST_POINT_PIXELS = 50;

export type PictureView = {
  readonly camera: THREE.PerspectiveCamera;
  readonly display: {
    readonly colour: ColourMode;
    readonly pointSize: number;
    readonly eyeDomeLighting: boolean;
  };
  readonly moving: boolean;
  readonly now: number;
  readonly pixelRatio: number;
  /** Another frame is wanted. */
  wake(): void;
};

/** When the GPU draws again, and what it is given: nothing is drawn at rest unless something has changed. */
export class GpuPicture {
  private pace: GpuPace;
  /** The one that the pace has measured: another GPU starts again. */
  private gpu: GpuRenderer | null = null;
  private measuredSeen = 0;
  /** Moving frames given since the pace last had one to measure. */
  private sinceMeasured = MEASURE_EVERY;
  /** What the last picture at rest took the GPU, in milliseconds. */
  private restMs = 0;
  /** The picture on screen was drawn at rest. */
  private drawnStill = false;
  /** The version of the table that is on screen: 0 without any, and -1 when it has to be drawn again. */
  private drawnVersion = -1;
  /** Of the picture on screen: the ranges of elevation and intensity that its colours span, and the camera's near plane. */
  private readonly drawnRanges = new Float64Array(5);
  /** In the last picture on the GPU, which can be fewer than the chosen nodes have while the camera moves. */
  points = 0;

  /** `start`: how many points a moving frame has before the GPU's time has been measured, asked again for each new GPU. */
  constructor(private readonly start: () => number) {
    // Replaced as soon as there is a GPU, before anything is drawn: `start` may need what is not made yet.
    this.pace = new GpuPace(0);
  }

  /**
   * What a pick is to look among: the nodes of the picture at rest. While the camera moves, fewer can be on screen, and a pick
   * among those would land on a coarse point or on what lies behind; the next picture at rest shows these. The table is filled
   * again with them, which the next moving frame undoes. Null at rest: the one on screen is that already, and nothing is filled.
   */
  tableToPick(open: OpenCloud): DrawnTable | null {
    return this.drawnStill
      ? null
      : (open.onGpu?.tableFor(this.pace.pointsAtRest) ?? null);
  }

  /** The next frame draws, whatever has not changed. */
  forget(): void {
    this.drawnVersion = -1;
  }

  draw(gpu: GpuRenderer, open: OpenCloud, view: PictureView): void {
    const { camera, display, moving, now, pixelRatio: ratio } = view;
    this.measure(gpu);
    const table = open.onGpu!.tableFor(
      moving ? this.pace.points : this.pace.pointsAtRest,
    );
    const version = table?.version ?? 0;
    const { elevationRange, intensityRange } = open.cloud.material;
    const ranges = this.drawnRanges;
    const isNew =
      version !== this.drawnVersion ||
      ranges[0] !== elevationRange[0] ||
      ranges[1] !== elevationRange[1] ||
      ranges[2] !== intensityRange[0] ||
      ranges[3] !== intensityRange[1] ||
      ranges[4] !== camera.near;
    if (!moving && !isNew) return;
    if (this.mustWait(gpu, moving, now)) {
      if (moving) this.drawnVersion = -1; // or the last of a movement would never be seen
      return view.wake();
    }
    if (moving) this.sinceMeasured++;
    this.drawnStill = !moving;
    this.drawnVersion = version;
    this.points = table?.points ?? 0;
    ranges.set(elevationRange, 0);
    ranges.set(intensityRange, 2);
    ranges[4] = camera.near;
    gpu.canvas.hidden = false;
    const { colour, pointSize, eyeDomeLighting } = display;
    gpu.draw(
      {
        camera,
        mode: colour,
        pointSize,
        leastRadius: 0.75 * ratio * pointSize,
        mostRadius: MOST_POINT_PIXELS / 2,
        eyeDome: eyeDomeLighting
          ? { strength: 0.4, radius: 1.2 * ratio }
          : null,
        elevation: elevationRange as [number, number],
        intensity: intensityRange as [number, number],
        palette: paletteOf(
          colour === "intensity" ? INTENSITY_STOPS : ELEVATION_STOPS,
        ),
        resolution: 1,
        background: BACKGROUND,
        still: !moving,
      },
      table,
      open.onGpu!.points,
    );
  }

  /** Gives the pace what the GPU measured, once: the same frame read on several ticks would count as several. */
  private measure(gpu: GpuRenderer): void {
    if (gpu !== this.gpu) {
      this.gpu = gpu;
      this.pace = new GpuPace(this.start());
      this.restMs = 0;
      this.sinceMeasured = MEASURE_EVERY;
    }
    if (gpu.time === null || gpu.measured === this.measuredSeen) return;
    this.measuredSeen = gpu.measured;
    if (gpu.measuredStill) {
      this.restMs = gpu.time;
      this.pace.addAtRest(gpu.time, gpu.pointsDrawn);
    } else {
      // Measured, even when too few points for the pace to learn from: waiting for an idle GPU again would not teach it more.
      this.pace.add(gpu.time, gpu.pointsDrawn);
      this.sinceMeasured = 0;
    }
  }

  private mustWait(gpu: GpuRenderer, moving: boolean, now: number): boolean {
    if (moving)
      return this.sinceMeasured >= MEASURE_EVERY ? !gpu.idle : gpu.busy;
    // At rest a frame never waits behind another, and is measured.
    if (!gpu.idle) return true;
    // Still and unchanged but for what arrives: not more often than the eye needs, nor than the GPU keeps up with.
    const gap = Math.max(
      ARRIVALS_MS - this.restMs,
      this.restMs * (1 / REST_SHARE - 1),
    );
    return this.drawnStill && this.drawnVersion >= 0 && now - gpu.doneAt < gap;
  }
}
