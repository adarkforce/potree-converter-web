import type { GpuPoints } from "./gpuPoints.js";
import { PICKED_WORDS, pickShader } from "./pickShader.js";
import { GROUPS_PER_PAGE } from "./shaders.js";

/** Lengths are those at distance 1 from the camera. */
export type PickRequest = {
  readonly direction: readonly [number, number, number];
  readonly tolerance: number;
  readonly pointSize: number;
  readonly leastRadius: number;
  readonly mostRadius: number;
  readonly sameSurface: number;
};
/** The node's place in the table that was drawn, and the point's in steps from the node's corner. */
export type PickResult = {
  readonly node: number;
  readonly steps: readonly [number, number, number];
};

const ENTRIES = ["findNearest", "findClosest", "take"] as const;
const NOTHING_YET = new Uint32Array([0, 0, 0, 0, 0x7f800000, 0x7f800000]);

/** Asks the GPU which point a click means: the page itself has no places of points. */
export class GpuPick {
  private constructor(
    private readonly device: GPUDevice,
    private readonly layout: GPUBindGroupLayout,
    private readonly pipelines: readonly GPUComputePipeline[],
    private readonly ray: GPUBuffer,
    private readonly picked: GPUBuffer,
  ) {}

  static async create(
    device: GPUDevice,
    bank: GPUBindGroupLayout,
    stride: number,
  ): Promise<GpuPick> {
    const types: readonly GPUBufferBindingType[] = [
      "uniform",
      "read-only-storage",
      "read-only-storage",
      "storage",
    ];
    const layout = device.createBindGroupLayout({
      entries: types.map((type, binding) => ({
        binding,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type },
      })),
    });
    const module = device.createShaderModule({ code: pickShader(stride) });
    const pipelines = await Promise.all(
      ENTRIES.map((entryPoint) =>
        device.createComputePipelineAsync({
          layout: device.createPipelineLayout({
            bindGroupLayouts: [layout, bank],
          }),
          compute: { module, entryPoint },
        }),
      ),
    );
    const ray = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const picked = device.createBuffer({
      size: PICKED_WORDS * 4,
      usage:
        GPUBufferUsage.STORAGE |
        GPUBufferUsage.COPY_DST |
        GPUBufferUsage.COPY_SRC,
    });
    return new GpuPick(device, layout, pipelines, ray, picked);
  }

  /** `nodes` and `corners`: as they are for drawing. Null: there is nothing near the ray, or no GPU any more. */
  async ask(
    question: PickRequest,
    nodes: GPUBuffer,
    corners: GPUBuffer,
    { banks }: GpuPoints,
  ): Promise<PickResult | null> {
    const { device } = this;
    const {
      direction,
      tolerance,
      pointSize,
      leastRadius,
      mostRadius,
      sameSurface,
    } = question;
    device.queue.writeBuffer(
      this.ray,
      0,
      new Float32Array([
        ...direction,
        tolerance,
        pointSize,
        leastRadius,
        mostRadius,
        sameSurface,
      ]),
    );
    device.queue.writeBuffer(this.picked, 0, NOTHING_YET);
    const answer = device.createBuffer({
      size: PICKED_WORDS * 4,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: this.layout,
        entries: [this.ray, nodes, corners, this.picked].map(
          (buffer, binding) => ({ binding, resource: { buffer } }),
        ),
      }),
    );
    for (const pipeline of this.pipelines) {
      pass.setPipeline(pipeline);
      for (const { binding, pages } of banks) {
        if (pages === 0) continue;
        pass.setBindGroup(1, binding);
        pass.dispatchWorkgroups(GROUPS_PER_PAGE, pages);
      }
    }
    pass.end();
    encoder.copyBufferToBuffer(this.picked, 0, answer, 0, PICKED_WORDS * 4);
    device.queue.submit([encoder.finish()]);
    try {
      await answer.mapAsync(GPUMapMode.READ);
      const [found, node, low, high] = new Uint32Array(
        answer.getMappedRange(),
      ) as unknown as [number, number, number, number];
      return found > 0
        ? {
            node,
            steps: [
              low & 0x1fffff,
              ((low >>> 21) | ((high & 0x3ff) << 11)) & 0x1fffff,
              (high >>> 10) & 0x1fffff,
            ],
          }
        : null;
    } catch {
      return null;
    } finally {
      answer.destroy();
    }
  }
}
