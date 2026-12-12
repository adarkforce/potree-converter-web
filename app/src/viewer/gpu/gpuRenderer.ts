import * as THREE from "three";
import { GpuCull } from "./gpuCull.js";
import { GpuPick, type PickRequest } from "./gpuPick.js";
import { GpuPoints } from "./gpuPoints.js";
import { WORDS, WORDS_WITH_COLOUR } from "../../points/decoder.js";
import {
  ENTRIES,
  PALETTE_SIZE,
  pointsShader,
  SHADE_SHADER,
  spreadShader,
  type Keeping,
} from "./shaders.js";
import { NODE_WORDS, type DrawnTable } from "./drawnTable.js";
import type { Picked } from "../picking/pickPoint.js";
import type { NearRay } from "../picking/nearRay.js";

/** TypeScript does not know it yet. */
const TOGETHER = "atomic-vec2u-min-max" as GPUFeatureName;
const VIEW_WORDS = 16 + 16 + 4;
/** Frames given to the GPU that are not finished: more would only be late. */
const MOST_UNDER_WAY = 2;
const MODES = [
  "rgb",
  "elevation",
  "intensity",
  "classification",
  "returns",
] as const;
/** Measured on the GPU with `?timing`, in milliseconds, in this order. */
const PASSES = ["cull", "points", "spread", "shade"] as const;
type PassTimes = Record<(typeof PASSES)[number], number>;

type GpuView = {
  readonly camera: THREE.PerspectiveCamera;
  readonly mode: (typeof MODES)[number];
  readonly pointSize: number;
  /** Of the points' discs, in pixels of the canvas. */
  readonly leastRadius: number;
  readonly mostRadius: number;
  readonly eyeDome: {
    readonly strength: number;
    readonly radius: number;
  } | null;
  readonly elevation: readonly [number, number];
  /** As the points have it, 0 to 65,535. */
  readonly intensity: readonly [number, number];
  /** Colours as 0xaabbggrr: see PALETTE_SIZE. */
  readonly palette: Uint32Array<ArrayBuffer>;
  /** Pixels drawn for one of the canvas, along each side. */
  readonly resolution: number;
  readonly background: number;
  /** The camera rests: the frame's time is that of a picture at rest. */
  readonly still: boolean;
};

/** `kept`: the nearest points, in one buffer or two. `buffers`: those, and the picture. */
type Pixels = {
  readonly width: number;
  readonly height: number;
  readonly kept: readonly GPUBuffer[];
  readonly buffers: readonly GPUBuffer[];
  readonly spread: GPUBindGroup;
  readonly shade: GPUBindGroup;
};
type Table = {
  readonly nodes: GPUBuffer;
  readonly corners: GPUBuffer;
  readonly room: number;
};
type Pipelines = {
  readonly points: readonly GPUComputePipeline[];
  readonly pick: GpuPick;
};
/** `bindings`: the numbers of its buffers, in order. */
type Layout = {
  readonly layout: GPUBindGroupLayout;
  readonly bindings: readonly number[];
};
type Layouts = {
  readonly points: Layout;
  readonly bank: GPUBindGroupLayout;
  readonly spread: Layout;
  readonly shade: Layout;
};

/** Draws points with compute shaders, which is several times faster than the GPU's own way of drawing them, into buffers that a last pass shades. */
export class GpuRenderer {
  readonly canvas = document.createElement("canvas");
  private readonly context: GPUCanvasContext;
  private readonly uniform: GPUBuffer;
  private readonly palette: GPUBuffer;
  private paletteShown: Uint32Array | null = null;
  private table: Table;
  private pixels: Pixels | null = null;
  /** Null when a buffer in it has been replaced. */
  private pointsGroup: GPUBindGroup | null = null;
  private cullGroup: GPUBindGroup | null = null;
  private corners = new Float32Array(0);
  private tableShown: DrawnTable | null = null;
  private versionShown = 0;
  /** Of the view, as the shaders read it. */
  private readonly view = new Float32Array(VIEW_WORDS);
  private readonly viewWords = new Uint32Array(this.view.buffer);
  private readonly turn = new THREE.Matrix4();
  private readonly projection = new THREE.Matrix4();
  private readonly colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: "clear",
    storeOp: "store",
  };
  private readonly shading: GPURenderPassDescriptor = {
    colorAttachments: [this.colorAttachment],
  };
  private underWay = 0;
  /** Numbers measured frames, across GPUs: none is ever given twice. */
  private static measuredFrames = 0;
  /** Milliseconds that the GPU took for the last frame that it was given alone, or null before the first. Frames that overlap are not measured. */
  time: number | null = null;
  /** In that frame. */
  pointsDrawn = 0;
  /** Of that frame: a new one is a new number, so that whoever reads it every tick counts it once. */
  measured = 0;
  /** That frame was drawn with the camera at rest. */
  measuredStill = false;
  /** When the GPU last finished a frame, as `performance.now()`. */
  doneAt = 0;
  /** Done when the GPU has stopped, or has no memory left. Nothing can be drawn with this one any more. */
  readonly lost: Promise<void>;
  private readonly sayLost: () => void;
  private ended = false;
  /** With `?timing`, where the GPU has timestamps: the time of each pass in the last frame that was measured. */
  passTimes: PassTimes | null = null;
  private readonly timing: Timing | null;

  private constructor(
    readonly device: GPUDevice,
    private readonly keeping: Keeping,
    private readonly layouts: Layouts,
    private readonly pipelines: Readonly<Record<3 | 4, Pipelines>>,
    private readonly culling: GpuCull,
    private readonly spread: GPUComputePipeline,
    private readonly shade: GPURenderPipeline,
    timed: boolean,
  ) {
    this.timing = timed ? makeTiming(device, this.colorAttachment) : null;
    let sayLost = () => {};
    this.lost = new Promise((resolve) => {
      sayLost = resolve;
    });
    this.sayLost = () => sayLost();
    this.context = this.canvas.getContext("webgpu")!;
    this.context.configure({
      device,
      format: navigator.gpu.getPreferredCanvasFormat(),
      alphaMode: "opaque",
    });
    this.uniform = this.makeBuffer(
      VIEW_WORDS * 4,
      GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    );
    this.palette = this.makeBuffer(PALETTE_SIZE * 4);
    this.table = this.makeTable(1024);
    void device.lost.then(() => this.lose());
  }

  /** Null where the browser has no WebGPU, or only one that its processor draws. */
  static async create(): Promise<GpuRenderer | null> {
    const adapter = await navigator.gpu?.requestAdapter({
      powerPreference: "high-performance",
    });
    if (!adapter || adapter.info.isFallbackAdapter) return null;
    const { maxBufferSize, maxStorageBufferBindingSize } = adapter.limits;
    const keeping = adapter.features.has(TOGETHER) ? "together" : "apart";
    const timed =
      new URLSearchParams(location.search).has("timing") &&
      adapter.features.has("timestamp-query");
    const device = await adapter.requestDevice({
      requiredFeatures: [
        ...(keeping === "together" ? [TOGETHER] : []),
        ...(timed ? ["timestamp-query" as GPUFeatureName] : []),
      ],
      // A picture of 10 million pixels needs buffers of 80 MB, which every GPU has. More is for larger screens.
      requiredLimits: {
        maxBufferSize: Math.min(maxBufferSize, 2 ** 30),
        maxStorageBufferBindingSize: Math.min(
          maxStorageBufferBindingSize,
          2 ** 30,
        ),
      },
    });
    const layouts = makeLayouts(device, keeping);
    const module = (code: string) => device.createShaderModule({ code });
    const pointsLayout = device.createPipelineLayout({
      bindGroupLayouts: [layouts.points.layout, layouts.bank],
    });
    const pointsPipelines = async (stride: number): Promise<Pipelines> => {
      const shader = module(pointsShader(stride, keeping));
      const make = (entryPoint: string) =>
        device.createComputePipelineAsync({
          layout: pointsLayout,
          compute: { module: shader, entryPoint },
        });
      const [pick, ...points] = await Promise.all([
        GpuPick.create(device, layouts.bank, stride),
        ...ENTRIES[keeping].map(make),
      ]);
      return { points, pick };
    };
    const shadeModule = module(SHADE_SHADER);
    const [plain, coloured, culling, spread, shade] = await Promise.all([
      pointsPipelines(WORDS),
      pointsPipelines(WORDS_WITH_COLOUR),
      GpuCull.create(device, layouts.bank, [WORDS, WORDS_WITH_COLOUR]),
      device.createComputePipelineAsync({
        layout: device.createPipelineLayout({
          bindGroupLayouts: [layouts.spread.layout],
        }),
        compute: {
          module: module(spreadShader(keeping)),
          entryPoint: "spread",
        },
      }),
      device.createRenderPipelineAsync({
        layout: device.createPipelineLayout({
          bindGroupLayouts: [layouts.shade.layout],
        }),
        vertex: { module: shadeModule, entryPoint: "corner" },
        fragment: {
          module: shadeModule,
          entryPoint: "shade",
          targets: [{ format: navigator.gpu.getPreferredCanvasFormat() }],
        },
      }),
    ]);
    return new GpuRenderer(
      device,
      keeping,
      layouts,
      { [WORDS]: plain, [WORDS_WITH_COLOUR]: coloured },
      culling,
      spread,
      shade,
      timed,
    );
  }

  /** The GPU still works on the frames before: another one now would be shown late. */
  get busy(): boolean {
    return this.underWay >= MOST_UNDER_WAY;
  }

  /** Nothing under way: a frame given now is measured. */
  get idle(): boolean {
    return this.underWay === 0;
  }

  /** Room for the points of a cloud, until its `destroy`. */
  holdPoints(coloured: boolean, mostBytes: number): GpuPoints {
    return new GpuPoints(
      this.device,
      this.layouts.bank,
      this.culling,
      coloured,
      mostBytes,
      () => this.lose(),
    );
  }

  resize(width: number, height: number): void {
    if (this.canvas.width === width && this.canvas.height === height) return;
    [this.canvas.width, this.canvas.height] = [width, height];
  }

  /** Draws a frame, or only the background when there is nothing. `points`: where those of the table are. */
  draw(view: GpuView, drawn: DrawnTable | null, points: GpuPoints): void {
    if (this.ended) return;
    const { device } = this;
    const { width, height } = this.canvas;
    if (
      drawn &&
      (this.tableShown !== drawn || this.versionShown !== drawn.version)
    )
      this.writeTable(drawn, points);
    const pixels = this.pixelsFor(width, height);
    const columns = Math.max(1, Math.floor(width * view.resolution));
    const rows = Math.max(1, Math.floor(height * view.resolution));
    this.writeView(view, columns, rows);
    if (this.paletteShown !== view.palette)
      device.queue.writeBuffer(
        this.palette,
        0,
        (this.paletteShown = view.palette) as Uint32Array<ArrayBuffer>,
      );

    const encoder = device.createCommandEncoder();
    for (const buffer of pixels.kept)
      encoder.clearBuffer(buffer, 0, columns * rows * (8 / pixels.kept.length));
    const { timing } = this;
    let pass = encoder.beginComputePass(timing?.passes[0]);
    if (drawn) {
      this.writeCorners(drawn, view.camera.position);
      this.pointsGroup ??= this.group(this.layouts.points, [
        this.uniform,
        ...pixels.kept,
        this.table.nodes,
        this.table.corners,
        this.palette,
      ]);
      this.cullGroup ??= this.culling.view(
        this.uniform,
        this.table.nodes,
        this.table.corners,
      );
      points.cull(pass, this.cullGroup);
    }
    pass = this.nextPass(encoder, pass, 1);
    if (drawn && this.pointsGroup) {
      pass.setBindGroup(0, this.pointsGroup);
      for (const pipeline of this.pipelinesFor(points).points)
        dispatchAll(pass, pipeline, points);
    }
    pass = this.nextPass(encoder, pass, 2);
    pass.setPipeline(this.spread);
    pass.setBindGroup(0, pixels.spread);
    pass.dispatchWorkgroups(Math.ceil(columns / 8), Math.ceil(rows / 8));
    pass.end();
    this.colorAttachment.view = this.context.getCurrentTexture().createView();
    const shading = encoder.beginRenderPass(timing?.shading ?? this.shading);
    shading.setPipeline(this.shade);
    shading.setBindGroup(0, pixels.shade);
    shading.draw(3);
    shading.end();
    this.submit(encoder, drawn?.points ?? 0, view.still);
  }

  /** Measured, each part is a pass of its own: this ends one and begins the next. Not measured, they are one. */
  private nextPass(
    encoder: GPUCommandEncoder,
    pass: GPUComputePassEncoder,
    part: number,
  ): GPUComputePassEncoder {
    const { timing } = this;
    if (!timing) return pass;
    pass.end();
    return encoder.beginComputePass(timing.passes[part]);
  }

  /** Sends the frame, with the times of its passes when they are measured, and notes how long the GPU took. */
  private submit(
    encoder: GPUCommandEncoder,
    count: number,
    still: boolean,
  ): void {
    const { device, timing } = this;
    const measuring = timing !== null && !timing.reading;
    if (measuring) {
      encoder.resolveQuerySet(
        timing.set,
        0,
        PASSES.length * 2,
        timing.resolved,
        0,
      );
      encoder.copyBufferToBuffer(
        timing.resolved,
        0,
        timing.read,
        0,
        PASSES.length * 16,
      );
    }
    const began = performance.now();
    device.queue.submit([encoder.finish()]);
    if (measuring) void this.readTimes(timing);
    this.underWay++;
    const alone = this.underWay === 1;
    void device.queue.onSubmittedWorkDone().then(() => {
      this.underWay--;
      this.doneAt = performance.now();
      if (!alone) return;
      this.time = this.doneAt - began;
      this.pointsDrawn = count;
      this.measuredStill = still;
      this.measured = ++GpuRenderer.measuredFrames;
    });
  }

  private async readTimes(timing: Timing): Promise<void> {
    timing.reading = true;
    try {
      await timing.read.mapAsync(GPUMapMode.READ);
      const stamps = new BigUint64Array(timing.read.getMappedRange());
      const times = {} as PassTimes;
      PASSES.forEach((name, i) => {
        times[name] = Number(stamps[i * 2 + 1]! - stamps[i * 2]!) / 1e6;
      });
      timing.read.unmap();
      this.passTimes = times;
    } catch {
      // The GPU has stopped.
    } finally {
      timing.reading = false;
    }
  }

  /**
   * The point that this ray from the camera means, in the scene, among the nodes of `drawn`: by default those drawn last.
   * Only the pages of nodes that the ray can pick from are given to the pick, and what is drawn is listed again at once after it.
   */
  async pick(
    camera: THREE.PerspectiveCamera,
    question: PickRequest,
    points: GpuPoints,
    toPick: DrawnTable | null = null,
  ): Promise<Picked | null> {
    // Null: the table on screen. A default parameter would not do: callers pass null, not undefined.
    const drawn = toPick ?? this.tableShown;
    if (this.ended || !drawn) return null;
    // Since it was drawn, nodes can have come and gone, and others can be where their points were.
    if (
      this.tableShown !== drawn ||
      this.versionShown !== drawn.version ||
      points.hasChanged
    )
      this.writeTable(drawn, points);
    this.writeCorners(drawn, camera.position);
    // Other nodes can be in the table by the time that the answer comes.
    const [corners, floats, nodes] = [
      drawn.corners.slice(0, drawn.nodes.length * 3),
      drawn.floats.slice(0, drawn.nodes.length * NODE_WORDS),
      drawn.nodes.slice(),
    ];
    points.list(
      drawn.nodes,
      nearRayOf(question, camera.position, drawn.origin),
    );
    // Given to the GPU before the first await: the list written next follows it on the queue.
    const asked = this.pipelinesFor(points).pick.ask(
      question,
      this.table.nodes,
      this.table.corners,
      points,
    );
    points.list(drawn.nodes);
    const answer = await asked;
    if (!answer) return null;
    const point = new THREE.Vector3(
      ...(answer.steps.map(
        (steps, axis) =>
          corners[answer.node * 3 + axis]! +
          steps * floats[answer.node * NODE_WORDS + axis]!,
      ) as [number, number, number]),
    );
    return { point, box: nodes[answer.node]?.boundingBox ?? null };
  }

  /** Those for points of so many words each. */
  private pipelinesFor(points: GpuPoints): Pipelines {
    return this.pipelines[(points.bytesPerPoint / 4) as 3 | 4];
  }

  /** Nothing is shown for now: what is needed for it is made again. */
  rest(): void {
    this.tableShown = null;
    this.pointsGroup = null;
    for (const buffer of this.pixels?.buffers ?? []) buffer.destroy();
    this.pixels = null;
  }

  private lose(): void {
    if (this.ended) return;
    this.destroy();
    this.sayLost();
  }

  destroy(): void {
    this.ended = true;
    this.device.destroy();
    this.canvas.remove();
  }

  private writeView(view: GpuView, width: number, height: number): void {
    const { view: words, turn, projection } = this;
    const { camera, resolution, elevation, intensity, eyeDome, background } =
      view;
    // The places that the shader gets are relative to the camera already: only its turn is left.
    turn.extractRotation(camera.matrixWorld).invert();
    words.set(
      projection.multiplyMatrices(camera.projectionMatrix, turn).elements,
      0,
    );
    const radius = view.leastRadius * resolution;
    words[16] = width;
    words[17] = height;
    words[18] = height / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    words[19] = view.pointSize;
    words[20] = radius;
    words[21] = view.mostRadius * resolution;
    words[22] = radius >= 1.25 ? 1 : 0;
    words[23] = camera.near;
    words[24] = elevation[0] - camera.position.z;
    words[25] = 1 / Math.max(elevation[1] - elevation[0], 1e-6);
    words[26] = intensity[0];
    words[27] = 1 / Math.max(intensity[1] - intensity[0], 1e-6);
    this.viewWords[28] = MODES.indexOf(view.mode);
    words[29] = eyeDome?.strength ?? 0;
    words[30] = (eyeDome?.radius ?? 0) * resolution;
    words[31] = resolution;
    words[32] = (background >> 16) / 255;
    words[33] = ((background >> 8) & 255) / 255;
    words[34] = (background & 255) / 255;
    words[35] = 1;
    this.device.queue.writeBuffer(this.uniform, 0, words);
  }

  private writeTable(drawn: DrawnTable, points: GpuPoints): void {
    const count = drawn.nodes.length;
    if (count > this.table.room) {
      this.table.nodes.destroy();
      this.table.corners.destroy();
      this.table = this.makeTable(2 ** Math.ceil(Math.log2(count)));
      this.pointsGroup = this.cullGroup = null;
    }
    this.device.queue.writeBuffer(
      this.table.nodes,
      0,
      drawn.words as Uint32Array<ArrayBuffer>,
      0,
      count * NODE_WORDS,
    );
    points.list(drawn.nodes);
    if (this.corners.length < this.table.room * 4)
      this.corners = new Float32Array(this.table.room * 4);
    this.tableShown = drawn;
    this.versionShown = drawn.version;
  }

  /** Small numbers, whatever the map's coordinates: the difference is taken with 64 bits, in each frame. */
  private writeCorners(
    { corners: places, nodes }: DrawnTable,
    { x, y, z }: THREE.Vector3,
  ): void {
    const { corners } = this;
    const end = nodes.length * 3;
    for (let from = 0, to = 0; from < end; from += 3, to += 4) {
      corners[to] = places[from]! - x;
      corners[to + 1] = places[from + 1]! - y;
      corners[to + 2] = places[from + 2]! - z;
    }
    this.device.queue.writeBuffer(
      this.table.corners,
      0,
      corners as Float32Array<ArrayBuffer>,
      0,
      nodes.length * 4,
    );
  }

  private makeTable(room: number): Table {
    return {
      room,
      nodes: this.makeBuffer(room * NODE_WORDS * 4),
      corners: this.makeBuffer(room * 16),
    };
  }

  private makeBuffer(
    size: number,
    usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  ): GPUBuffer {
    this.device.pushErrorScope("out-of-memory");
    const buffer = this.device.createBuffer({ size, usage });
    void this.device.popErrorScope().then(
      (error) => {
        if (error) this.lose();
      },
      () => {},
    );
    return buffer;
  }

  private pixelsFor(width: number, height: number): Pixels {
    if (
      this.pixels &&
      this.pixels.width === width &&
      this.pixels.height === height
    )
      return this.pixels;
    for (const buffer of this.pixels?.buffers ?? []) buffer.destroy();
    const { layouts } = this;
    const make = (bytes: number) =>
      this.makeBuffer(Math.max(1, width * height) * bytes);
    const kept = (this.keeping === "together" ? [8] : [4, 4]).map(make);
    const picture = make(8);
    this.pointsGroup = null;
    this.pixels = {
      width,
      height,
      kept,
      buffers: [...kept, picture],
      spread: this.group(layouts.spread, [this.uniform, ...kept, picture]),
      shade: this.group(layouts.shade, [this.uniform, picture]),
    };
    return this.pixels;
  }

  private group(layout: Layout, buffers: readonly GPUBuffer[]): GPUBindGroup {
    return this.device.createBindGroup({
      layout: layout.layout,
      entries: buffers.map((buffer, i) => ({
        binding: layout.bindings[i]!,
        resource: { buffer },
      })),
    });
  }
}

type Timing = {
  readonly set: GPUQuerySet;
  readonly resolved: GPUBuffer;
  readonly read: GPUBuffer;
  readonly passes: readonly {
    readonly timestampWrites: GPUComputePassTimestampWrites;
  }[];
  readonly shading: GPURenderPassDescriptor;
  reading: boolean;
};

function makeTiming(
  device: GPUDevice,
  colorAttachment: GPURenderPassColorAttachment,
): Timing {
  const set = device.createQuerySet({
    type: "timestamp",
    count: PASSES.length * 2,
  });
  const passes = PASSES.map((_, i) => ({
    timestampWrites: {
      querySet: set,
      beginningOfPassWriteIndex: i * 2,
      endOfPassWriteIndex: i * 2 + 1,
    },
  }));
  return {
    set,
    resolved: device.createBuffer({
      size: PASSES.length * 16,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    }),
    read: device.createBuffer({
      size: PASSES.length * 16,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    }),
    passes,
    shading: {
      colorAttachments: [colorAttachment],
      timestampWrites: passes[3]!.timestampWrites,
    },
    reading: false,
  };
}

/** The ray of a pick from the camera, in the coordinates of the nodes' boxes, and how far from it the shader may pick a point. */
function nearRayOf(
  { direction: [dx, dy, dz], tolerance, leastRadius, mostRadius }: PickRequest,
  camera: THREE.Vector3,
  origin: { readonly x: number; readonly y: number; readonly z: number },
): NearRay {
  return {
    x: camera.x - origin.x,
    y: camera.y - origin.y,
    z: camera.z - origin.z,
    dx,
    dy,
    dz,
    slope: Math.max(tolerance, leastRadius, mostRadius),
  };
}

/** Of the pages that are in the picture. */
function dispatchAll(
  pass: GPUComputePassEncoder,
  pipeline: GPUComputePipeline,
  { banks }: GpuPoints,
): void {
  pass.setPipeline(pipeline);
  for (const { culled, pages } of banks) {
    if (pages === 0) continue;
    pass.setBindGroup(1, culled.seen);
    pass.dispatchWorkgroupsIndirect(culled.arguments, 0);
  }
}

function makeLayouts(device: GPUDevice, keeping: Keeping): Layouts {
  const layout = (
    visibility: number,
    types: readonly (GPUBufferBindingType | null)[],
  ): Layout => {
    const entries = types.flatMap((type, binding) =>
      type ? [{ binding, visibility, buffer: { type } }] : [],
    );
    return {
      layout: device.createBindGroupLayout({ entries }),
      bindings: entries.map(({ binding }) => binding),
    };
  };
  const { COMPUTE, FRAGMENT } = GPUShaderStage;
  const apart = keeping === "apart";
  return {
    points: layout(COMPUTE, [
      "uniform",
      "storage",
      apart ? "storage" : null,
      "read-only-storage",
      "read-only-storage",
      "read-only-storage",
    ]),
    bank: layout(COMPUTE, ["read-only-storage", "read-only-storage"]).layout,
    spread: layout(COMPUTE, [
      "uniform",
      "read-only-storage",
      apart ? "read-only-storage" : null,
      "storage",
    ]),
    shade: layout(FRAGMENT, ["uniform", "read-only-storage"]),
  };
}
