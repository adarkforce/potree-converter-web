import * as THREE from "three";
import { CameraMotion } from "./camera/cameraMotion.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { PotreeRenderer } from "potree-core";
import {
  applyOverview,
  overviewOf,
  type Overview,
  type Range,
} from "./cloudOverview.js";
import { CanvasSize } from "./canvasSize.js";
import {
  chooseGpu,
  DrawingBackend,
  limitsFor,
} from "./backends/drawingBackend.js";
import { CloudPicker } from "./picking/cloudPicker.js";
import { GpuPicture } from "./gpu/gpuPicture.js";
import {
  COLOUR_TYPE,
  ELEVATION_STOPS,
  gradientOf,
  INTENSITY_STOPS,
  type ColourMode,
} from "./appearance/colours.js";
import { gpuStartOf, isFrugal, thisDevice, type Limits } from "./device.js";
import { FrameLoop } from "./frameLoop.js";
import { GpuRenderer } from "./gpu/gpuRenderer.js";
import {
  cornersOf,
  fitClipping,
  standFor,
  type StandardView,
} from "./camera/framing.js";
import { HeightsInView } from "./appearance/heightsInView.js";
import { MeasureTool } from "./picking/measureTool.js";
import { Navigation } from "./camera/navigation.js";
import { STILL, Stillness } from "./camera/stillness.js";
import { distanceToNearest } from "./picking/nearestPoint.js";
import { classesOf } from "./nodes/nodeGeometry.js";
import type { UnreadableOctree, OctreeFiles } from "./octreeFiles.js";
import { OpenCloud } from "./openCloud.js";
import { Quality } from "./quality.js";

export type Display = {
  readonly colour: ColourMode;
  /** Factor on the size that closes the gaps between points. */
  readonly pointSize: number;
  /** The most points at once, or null for as many as this device draws smoothly. */
  readonly points: number | null;
  readonly eyeDomeLighting: boolean;
};

export type ViewerState = {
  readonly pointsShown: number;
  /** The most points at once. */
  readonly points: number;
  /** The highest that it can be set to. */
  readonly mostPoints: number;
  /** Nodes are still arriving for this view. */
  readonly loading: boolean;
  /** The place that the cloud comes from has stopped answering. */
  readonly inTrouble: boolean;
  /** Over the network, since this cloud was opened. Undefined for one that is on this computer. */
  readonly bytesRead: number | undefined;
  /** Parts of this view could not be read. */
  readonly isLacking: boolean;
  readonly elevation: Range;
  readonly intensity: Range;
  readonly classes: readonly number[];
};

export type ViewerEvents = {
  readonly onState: (state: ViewerState) => void;
  /** The octree on screen cannot be read any more. The viewer shows nothing now. */
  readonly onLost: (reason: UnreadableOctree) => void;
};

const UNKNOWN = {
  elevation: [0, 1],
  intensity: [0, 1],
} as const satisfies Record<string, Range>;

type Shown = {
  readonly files: OctreeFiles;
  readonly open: OpenCloud;
  /** The point nearest to the camera, in the cloud's coordinates. */
  readonly nearest: THREE.Vector3;
  /** Known once the first node is there. */
  overview: Overview | null;
  /** In a wide cloud. Elsewhere the colours are the same from everywhere. */
  readonly heights: HeightsInView | null;
  classes: { readonly ofPoints: number; readonly values: readonly number[] };
  /** The person has chosen a place, maybe before there was anything to see. */
  placeChosen: boolean;
};

/** Shows one octree at a time. */
export class CloudViewer {
  private readonly quality: Quality;
  private readonly picture = new GpuPicture(() =>
    gpuStartOf(this.limits, thisDevice()),
  );
  /** What the page has been told, unless it has to be told again. */
  private reported: ViewerState | null = null;
  private reportedElevation: Range | null = null;
  private reportedIntensity: Range | null = null;
  /** Where the camera flies to, as another camera. */
  private readonly there = new THREE.PerspectiveCamera();
  private readonly motion = new CameraMotion();
  private readonly stillness = new Stillness();
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  /** Drawn over the finished picture: with eye-dome lighting, the cloud covers everything in its own scene. */
  private readonly overlay = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  private readonly potreeRenderer = new PotreeRenderer();
  private readonly controls: OrbitControls;
  private readonly navigation: Navigation;
  private readonly backend: DrawingBackend<Shown>;
  private readonly picker: CloudPicker;
  private readonly size: CanvasSize;
  private readonly measure: MeasureTool;
  private readonly loop = new FrameLoop((now, interval) =>
    this.frame(now, interval),
  );
  private display: Display = {
    colour: "elevation",
    pointSize: 1,
    points: null,
    eyeDomeLighting: true,
  };
  private shown: Shown | null = null;
  /** Of the cloud that is shown or being opened. They are read again after the GPU has given up. */
  private files: OctreeFiles | null = null;
  private opening = 0;
  private clearance = Infinity;
  private moving = false;
  private jumpsSeen = 0;

  /** Draws with WebGPU where there is one, unless the page's address says otherwise. Throws where the browser has no WebGL 2 either. */
  static async create(
    host: HTMLElement,
    events: ViewerEvents,
  ): Promise<CloudViewer> {
    return new CloudViewer(host, events, await chooseGpu());
  }

  private get gpu(): GpuRenderer | null {
    return this.backend.gpu;
  }

  private get limits(): Limits {
    return this.backend.limits;
  }

  private constructor(
    host: HTMLElement,
    private readonly events: ViewerEvents,
    gpu: GpuRenderer | null,
  ) {
    const limits = limitsFor(gpu);
    this.quality = new Quality(limits.points);
    // With WebGPU, what is left for this one are the marks over the picture.
    // Reversed depth where the browser has EXT_clip_control, and the usual depth where it has not.
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: gpu !== null,
      powerPreference: "high-performance",
      reversedDepthBuffer: true,
    });
    const canvas = this.renderer.domElement;
    canvas.tabIndex = 0;
    canvas.setAttribute("aria-label", "Point cloud");
    this.backend = new DrawingBackend<Shown>(
      {
        renderer: this.renderer,
        quality: this.quality,
        shown: () => this.shown,
        clear: () => this.clear(),
        resize: () => this.size.resize(),
        load: (files) => this.load(files),
        closeAsUnreadable: (reason) => this.closeAsUnreadable(reason),
        restored: (before) => {
          if (!this.shown) return;
          this.shown.overview = before?.overview ?? null;
          if (this.shown.overview)
            applyOverview(this.shown.open, this.shown.overview);
          this.applyDisplay();
        },
      },
      gpu,
      limits,
    );
    this.size = new CanvasSize({
      host,
      renderer: this.renderer,
      camera: this.camera,
      limits: () => this.limits,
      gpu: () => this.gpu,
      resolution: () => this.quality.resolution,
      moving: () => this.moving,
      resized: () => this.applyDisplay(),
    });
    this.picker = new CloudPicker({
      camera: this.camera,
      canvas,
      open: () => this.shown?.open ?? null,
      gpu: () => this.gpu,
      table: () =>
        this.shown && this.gpu
          ? this.picture.tableToPick(this.shown.open)
          : null,
      pixelRatio: () => this.renderer.getPixelRatio(),
      ask: (x, y) => this.picker.ask(x, y),
    });
    canvas.addEventListener("webglcontextlost", () => this.backend.interrupt());
    canvas.addEventListener(
      "webglcontextrestored",
      () => void this.backend.startAgain(),
    );
    host.append(canvas);
    this.backend.drawWith(gpu);

    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    const wake = () => this.loop.wake();
    this.navigation = new Navigation(
      this.camera,
      this.controls,
      canvas,
      this.overlay,
      {
        // Turning around a point needs it at once, and to the pixel only.
        pick: (x, y) => this.picker.pickDrawn(x, y),
        samplesAt: (x, y) => this.picker.samplesAt(x, y),
        wake,
        isOverCloud: (x, y) => this.picker.isOverCloud(x, y),
        clearance: () => this.clearance,
      },
    );
    this.measure = new MeasureTool(
      this.overlay,
      this.camera,
      canvas,
      host,
      (x, y) => this.picker.pick(x, y),
      wake,
    );
    new ResizeObserver(() => this.size.resize()).observe(host);
    this.size.follow();
  }

  /** Shows an octree and returns the ways it can be coloured. */
  async open(files: OctreeFiles): Promise<readonly ColourMode[]> {
    const open = await this.load(files);
    if (!open) return [];
    this.setDisplay({ ...this.display, colour: open.modes[0] ?? "elevation" });
    this.controls.minDistance = Math.max(
      Math.min(
        open.extent.getSize(new THREE.Vector3()).length() * 1e-5,
        open.finest * 10,
      ),
      1e-4,
    );
    this.goTo("start", false);
    return open.modes;
  }

  close(): void {
    this.opening++;
    this.backend.interrupted = null;
    this.backend.expecting = false;
    this.clear();
    this.replaceFiles(null);
    this.loop.wake();
  }

  setDisplay(display: Display): void {
    this.display = display;
    this.reported = null;
    this.quality.choose(display.points);
    if (this.gpu)
      this.shown?.open.allowFor(display.points ?? 0, this.limits.bytes);
    this.applyDisplay();
  }

  goTo(view: StandardView, animated = true): void {
    if (!this.shown) return;
    const { target, position } = standFor(
      view,
      this.shown.overview?.outline ?? cornersOf(this.shown.open.extent),
      this.camera,
    );
    this.navigation.goTo(target, position, animated);
  }

  /** Flies to a place in the file's coordinates, to look at it from the south, so many metres away. */
  flyTo([x, y, z]: readonly [number, number, number], metres: number): void {
    if (!this.shown) return;
    this.shown.placeChosen = true;
    const target = this.shown.open.toScene(new THREE.Vector3(x, y, z));
    this.navigation.goTo(
      target,
      target.clone().add(new THREE.Vector3(0.3, -0.75, 0.6).setLength(metres)),
      true,
    );
  }

  setMeasuring(measuring: boolean): void {
    this.measure.setEnabled(measuring);
    this.navigation.focusOnDoubleClick = !measuring;
    this.navigation.holdsClicks = measuring;
  }

  private replaceFiles(files: OctreeFiles | null): void {
    if (this.files !== files) this.files?.close?.();
    this.files = files;
  }

  private closeAsUnreadable(reason: UnreadableOctree): void {
    this.close();
    this.events.onLost(reason);
  }

  /** Null when something else was opened in the meantime. */
  private async load(files: OctreeFiles): Promise<OpenCloud | null> {
    const opening = ++this.opening;
    this.backend.interrupted = null;
    this.backend.expecting = true;
    this.replaceFiles(files);
    await this.backend.replacing;
    if (opening !== this.opening) return null;
    const { gpu } = this;
    const open = await OpenCloud.open(
      files,
      this.limits,
      { webgl: this.renderer, gpu },
      {
        onChange: () => this.loop.wake(),
        onLost: (reason) => {
          if (this.shown?.files === files) this.closeAsUnreadable(reason);
        },
      },
    ).finally(() => {
      if (opening === this.opening && this.gpu === gpu)
        this.backend.expecting = false;
    });
    if (opening !== this.opening) {
      open.close();
      return null;
    }
    if (this.gpu !== gpu) {
      open.close();
      return this.load(files);
    }
    this.clear();
    this.quality.aimFor(
      files.enoughPoints && (!this.gpu || isFrugal())
        ? files.enoughPoints
        : Infinity,
    );
    this.scene.add(open.cloud);
    this.shown = {
      files,
      open,
      nearest: new THREE.Vector3(Infinity),
      overview: null,
      heights: HeightsInView.isFor(open.extent) ? new HeightsInView() : null,
      classes: { ofPoints: 0, values: [] },
      placeChosen: false,
    };
    return open;
  }

  private clear(): void {
    this.measure.clear();
    this.picture.forget();
    this.reported = null;
    this.gpu?.rest();
    if (this.gpu) this.gpu.canvas.hidden = true;
    if (!this.shown) return;
    this.scene.remove(this.shown.open.cloud);
    this.shown.open.close();
    this.shown = null;
    // Both keep what they drew last, with all its points, until they draw something else.
    this.potreeRenderer.dispose();
    this.renderer.renderLists.dispose();
  }

  private applyDisplay(): void {
    const { colour, pointSize, eyeDomeLighting } = this.display;
    const ratio = this.renderer.getPixelRatio();
    // Without these the pass would keep depths in bytes, and shade everything.
    const floats = this.renderer.extensions.has("EXT_color_buffer_float");
    // The canvas's depth has 24 bits: two surfaces 1 m apart 5 km away get one. With reversed depth the points go
    // through the pass's target, whose depth has 32-bit floats, also without lighting: with no weight and one
    // neighbour, the pass gives their colours as they are. Elsewhere it would cost a pass over the screen for nothing.
    const lit = eyeDomeLighting && floats;
    const enabled =
      lit || (floats && this.renderer.capabilities.reversedDepthBuffer);
    this.potreeRenderer.setEDL({
      enabled,
      strength: lit ? 0.4 : 0,
      radius: 1.2 * ratio,
      neighbourCount: lit ? 8 : 1,
    });
    if (this.shown) {
      const { material } = this.shown.open.cloud;
      material.pointColorType = COLOUR_TYPE[colour];
      material.gradient = gradientOf(
        colour === "intensity" ? INTENSITY_STOPS : ELEVATION_STOPS,
      );
      material.size = pointSize;
      material.minSize = 1.5 * ratio * pointSize;
    }
    this.picture.forget();
    this.loop.wake();
  }

  private frame(now: number, interval: number | null): boolean {
    const { shown } = this;
    const began = performance.now();
    const hasMarks = !this.renderer.getContext().isContextLost();
    if (!hasMarks && !this.gpu) return false;
    if (!shown) {
      this.renderer.clear();
      return false;
    }
    const steered = this.navigation.update(now);
    this.controls.update();
    this.clearance = distanceToNearest(
      shown.open,
      this.camera.position,
      shown.nearest,
    );
    const near = Math.min(
      this.clearance,
      this.camera.position.distanceTo(this.controls.target),
    );
    this.navigation.settle(near * STILL, STILL);
    fitClipping(this.camera, shown.open.extent, this.clearance);
    this.camera.updateMatrixWorld();
    this.setMoving(
      this.stillness.update(
        this.camera,
        near,
        steered,
        this.navigation.isWheeling(now),
      ),
    );
    this.measure.update();

    // What the camera did before a jump says nothing of what it does after it.
    if (this.jumpsSeen !== this.navigation.jumps) {
      this.jumpsSeen = this.navigation.jumps;
      this.motion.reset();
    }
    // What the camera did in this frame: one that has stopped is not looked ahead of, while the picture settles.
    const { changed } = this.stillness;
    this.motion.update(this.camera, now, changed);
    // A flight knows where it ends, and slows down before it: what the camera did a moment ago would overshoot.
    const destination = this.cameraThere();
    const ahead =
      changed && !destination
        ? this.motion.after(this.camera, shown.open.delay)
        : null;
    const { full } = shown.open.update({
      camera: this.camera,
      ahead,
      destination,
      points: this.quality.points,
      moving: this.moving,
    });
    if (!shown.overview && this.readOverview(shown) && !shown.placeChosen)
      this.goTo("start", false);
    const colours =
      this.display.colour === "elevation"
        ? shown.heights?.update(shown.open.drawn, this.camera, now)
        : null;
    if (colours) shown.open.cloud.material.elevationRange = [...colours.range];
    if (this.gpu)
      this.picture.draw(this.gpu, shown.open, {
        camera: this.camera,
        display: this.display,
        moving: this.moving,
        now,
        pixelRatio: this.renderer.getPixelRatio(),
        wake: () => this.loop.wake(),
      });
    else {
      this.potreeRenderer.render({
        renderer: this.renderer,
        scene: this.scene,
        camera: this.camera,
        pointClouds: [shown.open.cloud],
      });
      this.renderer.autoClear = false;
    }
    if (hasMarks) this.drawMarks();
    this.renderer.autoClear = true;

    this.report(shown);
    if (interval !== null && !this.gpu)
      this.quality.add({
        interval,
        work: performance.now() - began,
        full,
        still: !this.moving,
      });
    // At rest too, while the device may draw more of what the view has: otherwise the first careful number stays until the person moves.
    const trying = !this.moving && !this.gpu && this.quality.wantsMore;
    return (
      this.moving || shown.open.loading || colours?.changing === true || trying
    );
  }

  /** With WebGPU they have a canvas of their own, which is left alone while there are none. */
  private drawMarks(): void {
    const marked = this.overlay.children.some(({ visible }) => visible);
    if (!this.gpu || marked || this.backend.marked)
      this.renderer.render(this.overlay, this.camera);
    this.backend.marked = marked;
  }

  private cameraThere(): THREE.PerspectiveCamera | null {
    const { destination } = this.navigation;
    if (!destination) return null;
    const { there } = this;
    there.copy(this.camera);
    there.position.copy(destination.position);
    there.lookAt(destination.target);
    [there.near, there.far] = [
      destination.position.distanceTo(destination.target) * 0.01,
      1e9,
    ];
    there.updateProjectionMatrix();
    there.updateMatrixWorld();
    return there;
  }

  /** The picture is only coarser, on devices that need it, while it changes anyway. */
  private setMoving(moving: boolean): void {
    this.moving = moving;
    this.size.adjust();
  }

  /** Tells the page when something is another than it was: writing the same text again costs it a layout. */
  private report(shown: Shown): void {
    const { open } = shown;
    // The cloud's own count includes nodes that are still on their way.
    const pointsChosen = open.drawn.reduce(
      (sum, node) => sum + node.numPoints,
      0,
    );
    if (
      this.display.colour === "classification" &&
      !open.loading &&
      shown.classes.ofPoints !== pointsChosen
    ) {
      shown.classes = {
        ofPoints: pointsChosen,
        values: classesOf(
          open.drawn.map(({ sceneNode }) => sceneNode.geometry),
        ),
      };
    }
    const pointsShown = this.gpu ? this.picture.points : pointsChosen;
    const { elevation: usual, intensity } = shown.overview ?? UNKNOWN;
    const elevation = shown.heights?.range ?? usual;
    const { reported } = this;
    if (
      reported &&
      reported.pointsShown === pointsShown &&
      reported.points === this.quality.points &&
      reported.mostPoints === this.limits.points.most &&
      reported.loading === open.loading &&
      reported.inTrouble === open.inTrouble &&
      reported.isLacking === open.isLacking &&
      reported.bytesRead === shown.files.bytesRead &&
      this.reportedElevation === elevation &&
      this.reportedIntensity === intensity &&
      reported.classes === shown.classes.values
    )
      return;
    [this.reportedElevation, this.reportedIntensity] = [elevation, intensity];
    this.reported = {
      pointsShown,
      points: this.quality.points,
      mostPoints: this.limits.points.most,
      loading: open.loading,
      inTrouble: open.inTrouble,
      bytesRead: shown.files.bytesRead,
      isLacking: open.isLacking,
      elevation: [elevation[0] + open.originZ, elevation[1] + open.originZ],
      intensity: shown.overview ? open.intensitiesOf(intensity) : intensity,
      classes: shown.classes.values,
    };
    this.events.onState(this.reported);
  }

  /** Reads the first node, which holds a sample of the whole cloud unless it is empty. False until it has arrived. */
  private readOverview(shown: Shown): boolean {
    const overview = overviewOf(shown.open);
    if (!overview) return false;
    shown.overview = overview;
    applyOverview(shown.open, overview);
    return true;
  }
}
