import * as THREE from "three";
import {
  PointShape,
  PointSizeType,
  Potree,
  type PointCloudOctree,
} from "potree-core";
import { GpuDrawing } from "./gpu/gpuDrawing.js";
import { colourModes, type Range } from "./cloudOverview.js";
import {
  classificationColours,
  type ColourMode,
} from "./appearance/colours.js";
import type { Grid } from "../points/frame.js";
import {
  layoutOf,
  type Attribute,
  type Scale,
} from "../points/attributeLayout.js";
import { DecoderPool } from "./nodes/decoderPool.js";
import { bytesFor, pointsFor, type Limits } from "./device.js";
import type { Drawing, DrawnNode, View } from "./backends/drawing.js";
import type { GpuRenderer } from "./gpu/gpuRenderer.js";
import { NodeLoader, type LoaderEvents } from "./nodes/nodeLoader.js";
import { NodeMemory } from "./nodes/nodeMemory.js";
import { NodePoints } from "./nodes/nodePoints.js";
import { NodeTree } from "./nodes/nodeTree.js";
import type { OctreeFiles } from "./octreeFiles.js";
import { PointSpacing } from "./appearance/pointSpacing.js";
import { WebglDrawing } from "./backends/webglDrawing.js";
import type { Picked } from "./picking/pickPoint.js";

/** What this file changes in potree-core, which its types do not tell. */
type InsideGeometry = {
  maxNumNodesLoading: number;
  readonly pointAttributes: { readonly attributes: readonly Attribute[] };
  readonly loader: {
    load(node: unknown): void;
    readonly metadata: { readonly encoding: string };
    readonly scale: Grid["scale"];
    readonly offset: Grid["offset"];
  };
};

/** What draws: the GPU, and the WebGL renderer where that is not to be had. */
export type Renderers = {
  readonly webgl: THREE.WebGLRenderer;
  readonly gpu: GpuRenderer | null;
};

/** Of each frame, to put nodes that have arrived into the scene. */
const ADDING_MS = 4;
/** Points in memory before what one of them takes is known well enough to plan with. */
const KNOWN_AFTER = 200_000;
/** For the exact place of a picked point: a large node of a country takes a few seconds. */
const EXACT_WAIT_MS = 20_000;

/**
 * An octree on screen. Which of its nodes are loaded, when, and how long they are
 * kept is decided here, within fixed limits.
 */
export class OpenCloud {
  readonly modes: readonly ColourMode[];
  readonly spacing: PointSpacing;
  /** Holds every point. The scene's origin is at its centre. */
  readonly extent: THREE.Box3;
  /** From the metadata, with the strays, and as the points have it: 0 to 65,535. */
  readonly intensity: Range;
  /** Height of the scene's origin in the file's coordinates. */
  readonly originZ: number;
  private readonly origin: THREE.Vector3;
  private readonly points: NodePoints;
  /** The distance between points where the octree is finest. */
  readonly finest: number;
  private readonly tree: NodeTree;
  private readonly memory: NodeMemory;
  /** The points that the person asked for, while the bytes for them may still change. */
  private asked: { readonly points: number; readonly least: number } | null =
    null;
  private sized = false;
  private readonly decoders: DecoderPool;
  private readonly loader: NodeLoader;
  private readonly drawing: Drawing;
  /** Of the numbers that the points have for intensities. */
  private readonly intensityScale: Scale;

  static async open(
    files: OctreeFiles,
    limits: Limits,
    renderers: Renderers,
    events: LoaderEvents,
  ): Promise<OpenCloud> {
    const potree = new Potree();
    // It asks for the first nodes by itself, before anything can be changed. They are refused, and asked for again later.
    const cloud = await potree.loadPointCloud("metadata.json", {
      getUrl: async (file) => `octree/${file}`,
      fetch: async (url) => {
        if (url !== "octree/metadata.json") throw new Error("Later.");
        return files.metadata();
      },
    });
    while ((cloud.pcoGeometry.root as unknown as { loading: boolean }).loading)
      await new Promise((resolve) => setTimeout(resolve));
    return new OpenCloud(potree, cloud, files, limits, renderers, events);
  }

  private constructor(
    potree: Potree,
    readonly cloud: PointCloudOctree,
    files: OctreeFiles,
    limits: Limits,
    { webgl, gpu }: Renderers,
    events: LoaderEvents,
  ) {
    const { pcoGeometry, material } = cloud;
    const {
      pointAttributes: { attributes },
      loader: { metadata, scale, offset },
    } = pcoGeometry as unknown as InsideGeometry;
    const corner = cloud.position.clone();
    this.modes = colourModes(cloud);
    const coloured = this.modes.includes("rgb");
    const layout = layoutOf(attributes, metadata.encoding, coloured);
    this.tree = new NodeTree(cloud);
    this.memory = new NodeMemory(this.tree, limits.bytes);
    this.decoders = new DecoderPool(layout, gpu === null, limits.decoders);
    if (!files.points) this.decoders.warm();
    // Map coordinates are too large for the GPU's 32-bit numbers: the scene is centred on the cloud.
    const box = extentOf(
      attributes,
      pcoGeometry.boundingBox.clone().translate(corner),
    );
    const points = new NodePoints({
      files,
      decoders: this.decoders,
      forWebGL: gpu === null,
      grid: { scale, offset },
      extent: box,
      corner,
    });
    this.points = points;
    this.loader = new NodeLoader(
      { files, tree: this.tree, points, most: limits.requests },
      {
        ...events,
        onChange: () => {
          this.drawing.changed();
          events.onChange();
        },
      },
    );
    this.spacing = new PointSpacing(cloud);
    this.finest = pcoGeometry.spacing / 2 ** this.tree.levels;

    const origin = box.getCenter(new THREE.Vector3());
    this.extent = box.clone().translate(origin.clone().negate());
    this.originZ = origin.z;
    this.origin = origin;
    this.intensityScale = layout.intensity;
    const { from, to } = layout.intensity;
    const ends = [
      attributes.find(({ name }) => name === "intensity")?.range,
    ].flat(2) as number[];
    this.intensity =
      ends.length === 2 && ends.every(Number.isFinite)
        ? ([ends[0]!, ends[1]!].map(
            (value) => ((value - from) / (to - from)) * 65_535,
          ) as unknown as Range)
        : [0, 65_535];
    cloud.position.sub(origin);
    cloud.updateMatrixWorld(true);

    material.shape = PointShape.CIRCLE;
    material.pointSizeType = PointSizeType.ADAPTIVE;
    material.classification = classificationColours();
    // Show the colours as they are stored.
    material.outputColorEncoding = material.inputColorEncoding;
    this.takeOver(potree);
    const parts = {
      cloud,
      tree: this.tree,
      memory: this.memory,
      loader: this.loader,
      coloured,
      spacing: this.spacing,
    };
    this.drawing = gpu
      ? new GpuDrawing({ ...parts, gpu, mostBytes: limits.bytes })
      : new WebglDrawing({ ...parts, potree, renderer: webgl });
  }

  /** Those on screen. */
  get drawn(): readonly DrawnNode[] {
    return this.drawing.drawn;
  }

  /** With WebGPU: what the GPU needs to know of them. */
  get onGpu(): GpuDrawing | null {
    return this.drawing instanceof GpuDrawing ? this.drawing : null;
  }

  /**
   * A picked point where the file has it, in the scene: the drawn one can be off by
   * centimetres in a node kilometres wide. The drawn one when its node cannot be read.
   */
  async exact({ point, box }: Picked): Promise<THREE.Vector3> {
    const node = box && this.tree.nodeAt(box);
    if (!node || !this.tree.holds(node) || this.tree.continues(node))
      return point;
    const near = point.clone().add(this.origin).toArray();
    const found = await this.points
      .exact(
        node,
        this.tree.recordOf(node),
        near,
        AbortSignal.timeout(EXACT_WAIT_MS),
      )
      .catch(() => null);
    return found ? new THREE.Vector3(...found).sub(this.origin) : point;
  }

  /** A place in the file's coordinates. */
  toScene(place: THREE.Vector3): THREE.Vector3 {
    return place.clone().sub(this.origin);
  }

  /** As the file has them. */
  intensitiesOf([low, high]: Range): Range {
    const { from, to } = this.intensityScale;
    return [
      from + (low / 65_535) * (to - from),
      from + (high / 65_535) * (to - from),
    ];
  }

  /** Of all nodes in memory: enough for so many points on the GPU, and at least `least` bytes. Sized again once what a point takes is known. */
  allowFor(points: number, least: number): void {
    this.asked = { points, least };
    this.sized = this.bytesPerPoint > 0;
    this.memory.limitTo(Math.max(least, bytesFor(points, this.bytesPerPoint)));
  }

  /** What a point of this cloud takes in memory, as far as enough of them have come to tell; 0 before. */
  get bytesPerPoint(): number {
    const { points, bytes } = this.memory;
    return points >= KNOWN_AFTER ? bytes / points : 0;
  }

  /** Seconds from asking for a node to having it. */
  get delay(): number {
    return this.loader.delay;
  }

  get loading(): boolean {
    return this.loader.loading;
  }

  get inTrouble(): boolean {
    return this.loader.inTrouble;
  }

  get isLacking(): boolean {
    return this.loader.isLacking;
  }

  /**
   * Every node that this view needs and the number of points allows is on screen
   * or on its way. `full`: it needs more than that.
   */
  update(view: View): { readonly full: boolean } {
    this.memory.atRest = !view.moving;
    this.addArrived();
    this.loader.giveUpLeft();
    // Where the view takes most of the memory, nothing is left of where the camera was a moment ago.
    const points = this.onGpu
      ? Math.min(view.points, pointsFor(this.memory.limit, this.bytesPerPoint))
      : view.points;
    return this.drawing.choose({ ...view, points });
  }

  /** potree-core starts workers for each cloud and never ends them. */
  close(): void {
    this.loader.close();
    this.decoders.close();
    this.drawing.close();
    this.cloud.dispose();
  }

  /** It would load nodes by itself. */
  private takeOver(potree: Potree): void {
    const geometry = this.cloud.pcoGeometry as unknown as InsideGeometry;
    potree.maxNumNodesLoading = Infinity;
    geometry.maxNumNodesLoading = Infinity;
    geometry.loader.load = () => {};
  }

  /** At least one, and as many as fit in a small part of the frame. */
  private addArrived(): void {
    const until = performance.now() + ADDING_MS;
    do {
      const arrived = this.loader.takeArrived();
      if (!arrived) return;
      const { node, points } = arrived;
      let bytes = this.drawing.add(node, arrived);
      // The GPU's pages are full before the limit is reached when many nodes arrive in one frame: what is not drawn makes room.
      let gone = false;
      while (bytes === null && !gone && this.memory.dropOldest()) {
        gone = !this.tree.holds(node) || node.parent?.loaded === false; // the node above it made room: it can come again
        if (!gone) bytes = this.drawing.add(node, arrived);
      }
      if (gone) continue;
      if (bytes === null) {
        // Everything on the GPU is drawn now: less of it can be on screen.
        this.asked = null;
        this.memory.limitTo(this.memory.bytes * 0.9);
        this.drawing.changed();
        return;
      }
      this.tree.count(node, points);
      this.memory.add(node, bytes + this.tree.pieceBytes(node), points);
      if (!this.sized && this.asked && this.bytesPerPoint > 0)
        this.allowFor(this.asked.points, this.asked.least);
    } while (performance.now() < until);
  }
}

/** The points' own bounds, which the metadata has, or the octree's box, which is a cube. */
function extentOf(
  attributes: readonly Attribute[],
  cube: THREE.Box3,
): THREE.Box3 {
  const range = attributes.find(({ name }) => name === "position")?.range as
    readonly [readonly number[], readonly number[]] | undefined;
  const bounds = new THREE.Box3(
    new THREE.Vector3(...(range?.[0] ?? [])),
    new THREE.Vector3(...(range?.[1] ?? [])),
  );
  const known =
    range?.flat().every(Number.isFinite) &&
    !bounds.isEmpty() &&
    cube
      .clone()
      .expandByScalar(cube.getSize(new THREE.Vector3()).x * 1e-6)
      .containsBox(bounds);
  return known ? bounds : cube;
}
