import { GROUP_POINTS, GROUPS_PER_PAGE, NODE, STEPS, VIEW } from "./shaders.js";
import { PAGE_POINTS } from "./pagePool.js";

/** Of a page's box: the smallest steps, and then the largest. */
const BOX_WORDS = 6;
const ARGUMENTS_BYTES = 16;

/** Finds the box of each page that has been written. A group of the shader does one page. */
const measureShader = (stride: number) => /* wgsl */ `
@group(0) @binding(0) var<storage, read> points: array<u32>;
/** Where each page is, with how many points it has. */
@group(0) @binding(1) var<storage, read> written: array<u32>;
@group(0) @binding(2) var<storage, read_write> boxes: array<u32>;
var<workgroup> largest: array<atomic<u32>, 3>;
/** Less than 0x1fffff by so much: they begin with 0. */
var<workgroup> smallest: array<atomic<u32>, 3>;

${STEPS}
@compute @workgroup_size(${GROUP_POINTS})
fn measure(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  let page = written[group.x] & 0xffffu;
  let count = written[group.x] >> 16u;
  var high = vec3u(0u);
  var low = vec3u(0u);
  for (var i = local; i < count; i += ${GROUP_POINTS}u) {
    let word = (page * ${PAGE_POINTS}u + i) * ${stride}u;
    let steps = stepsOf(points[word], points[word + 1u]);
    high = max(high, steps);
    low = max(low, 0x1fffffu - steps);
  }
  for (var axis = 0u; axis < 3u; axis++) {
    atomicMax(&largest[axis], high[axis]);
    atomicMax(&smallest[axis], low[axis]);
  }
  workgroupBarrier();
  if (local > 2u) { return; }
  boxes[page * ${BOX_WORDS}u + local] = 0x1fffffu - atomicLoad(&smallest[local]);
  boxes[page * ${BOX_WORDS}u + 3u + local] = atomicLoad(&largest[local]);
}`;

/** Lists the pages of which something can be in the picture, and how many there are for the next dispatch. */
const CULL_SHADER = /* wgsl */ `${VIEW}
${NODE}
struct Arguments { groups: u32, pages: atomic<u32>, one: u32, listed: u32 }
@group(0) @binding(1) var<storage, read> nodes: array<Node>;
@group(0) @binding(2) var<storage, read> corners: array<vec4f>;
@group(1) @binding(0) var<storage, read> pages: array<vec2u>;
@group(1) @binding(1) var<storage, read> boxes: array<u32>;
@group(1) @binding(2) var<storage, read_write> seen: array<vec2u>;
@group(1) @binding(3) var<storage, read_write> arguments: Arguments;

fn row(i: u32) -> vec4f { return vec4f(view.toPicture[0][i], view.toPicture[1][i], view.toPicture[2][i], view.toPicture[3][i]); }
fn boxAt(at: u32) -> vec3f { return vec3f(f32(boxes[at]), f32(boxes[at + 1u]), f32(boxes[at + 2u])); }

@compute @workgroup_size(64)
fn cull(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arguments.listed) { return; }
  let page = pages[id.x];
  let step = nodes[page.x].step;
  let box = (page.y & 0xffffu) * ${BOX_WORDS}u;
  let low = boxAt(box) * step;
  let high = boxAt(box + 3u) * step;
  let middle = vec4f(corners[page.x].xyz + (low + high) * 0.5, 1.0);
  let half = (high - low) * 0.5;
  let ahead = row(3u);
  // A disc can reach into the picture from outside.
  let wide = ahead * (1.0 + 2.0 * view.mostRadius / view.size.x);
  let tall = ahead * (1.0 + 2.0 * view.mostRadius / view.size.y);
  var sides = array<vec4f, 5>(ahead - vec4f(0.0, 0.0, 0.0, view.near), wide + row(0u), wide - row(0u), tall + row(1u), tall - row(1u));
  for (var i = 0; i < 5; i++) {
    if (dot(sides[i], middle) + dot(abs(sides[i].xyz), half) < 0.0) { return; }
  }
  seen[atomicAdd(&arguments.pages, 1u)] = page;
}`;

/** `pages` and `points` are those of the bank. */
export type Culled = {
  readonly measuring: GPUBindGroup;
  readonly culling: GPUBindGroup;
  /** The points, and the pages that are in the picture. */
  readonly seen: GPUBindGroup;
  readonly arguments: GPUBuffer;
  readonly written: GPUBuffer;
  readonly buffers: readonly GPUBuffer[];
};

/** Leaves out the pages that are not in the picture, on the GPU: the page's thread only chooses nodes. */
export class GpuCull {
  private readonly arguments = new Uint32Array([GROUPS_PER_PAGE, 0, 1, 0]);

  private constructor(
    private readonly device: GPUDevice,
    private readonly bank: GPUBindGroupLayout,
    private readonly layouts: {
      readonly measure: GPUBindGroupLayout;
      readonly view: GPUBindGroupLayout;
      readonly cull: GPUBindGroupLayout;
    },
    private readonly measuring: Readonly<Record<number, GPUComputePipeline>>,
    private readonly culling: GPUComputePipeline,
  ) {}

  /** `bank`: the layout of a bank's points and a list of its pages. `strides`: words a point. */
  static async create(
    device: GPUDevice,
    bank: GPUBindGroupLayout,
    strides: readonly number[],
  ): Promise<GpuCull> {
    const layout = (types: readonly GPUBufferBindingType[]) =>
      device.createBindGroupLayout({
        entries: types.map((type, binding) => ({
          binding,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type },
        })),
      });
    const layouts = {
      measure: layout(["read-only-storage", "read-only-storage", "storage"]),
      view: layout(["uniform", "read-only-storage", "read-only-storage"]),
      cull: layout([
        "read-only-storage",
        "read-only-storage",
        "storage",
        "storage",
      ]),
    };
    const pipeline = (bindGroupLayouts: GPUBindGroupLayout[], code: string) =>
      device.createComputePipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts }),
        compute: { module: device.createShaderModule({ code }) },
      });
    const [culling, ...measuring] = await Promise.all([
      pipeline([layouts.view, layouts.cull], CULL_SHADER),
      ...strides.map((stride) =>
        pipeline([layouts.measure], measureShader(stride)),
      ),
    ]);
    return new GpuCull(
      device,
      bank,
      layouts,
      Object.fromEntries(strides.map((stride, i) => [stride, measuring[i]!])),
      culling,
    );
  }

  /** What a bank of so many pages needs besides its points and the list of all pages drawn. */
  hold(points: GPUBuffer, pages: GPUBuffer, pageCount: number): Culled {
    const { STORAGE, COPY_DST, INDIRECT } = GPUBufferUsage;
    const make = (size: number, usage = STORAGE) =>
      this.device.createBuffer({ label: "culling", size, usage });
    const [boxes, seen, args, written] = [
      make(pageCount * BOX_WORDS * 4),
      make(pageCount * 8),
      make(ARGUMENTS_BYTES, STORAGE | COPY_DST | INDIRECT),
      make(pageCount * 4, STORAGE | COPY_DST),
    ];
    return {
      measuring: this.group(this.layouts.measure, [points, written, boxes]),
      culling: this.group(this.layouts.cull, [pages, boxes, seen, args]),
      seen: this.group(this.bank, [points, seen]),
      arguments: args,
      written,
      buffers: [boxes, seen, args, written],
    };
  }

  /** For the buffers that the view and the drawn nodes are in. */
  view(uniform: GPUBuffer, nodes: GPUBuffer, corners: GPUBuffer): GPUBindGroup {
    return this.group(this.layouts.view, [uniform, nodes, corners]);
  }

  /** The boxes of pages that have been written. */
  measure(
    pass: GPUComputePassEncoder,
    stride: number,
    { measuring, written }: Culled,
    pages: Uint32Array<ArrayBuffer>,
    count: number,
  ): void {
    this.device.queue.writeBuffer(written, 0, pages, 0, count);
    pass.setPipeline(this.measuring[stride]!);
    pass.setBindGroup(0, measuring);
    pass.dispatchWorkgroups(count);
  }

  cull(
    pass: GPUComputePassEncoder,
    view: GPUBindGroup,
    { culling, arguments: args }: Culled,
    pages: number,
  ): void {
    this.arguments[3] = pages;
    this.device.queue.writeBuffer(args, 0, this.arguments);
    pass.setPipeline(this.culling);
    pass.setBindGroup(0, view);
    pass.setBindGroup(1, culling);
    pass.dispatchWorkgroups(Math.ceil(pages / 64));
  }

  private group(
    layout: GPUBindGroupLayout,
    buffers: readonly GPUBuffer[],
  ): GPUBindGroup {
    return this.device.createBindGroup({
      layout,
      entries: buffers.map((buffer, binding) => ({
        binding,
        resource: { buffer },
      })),
    });
  }
}
