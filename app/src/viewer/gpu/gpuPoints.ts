import { WORDS, WORDS_WITH_COLOUR } from "../../points/decoder.js";
import type { GeometryNode } from "../nodes/nodeTree.js";
import type { Loaded } from "../nodes/nodePoints.js";
import type { GpuCull, Culled } from "./gpuCull.js";
import { isNearRay, type NearRay } from "../picking/nearRay.js";
import { PAGE_POINTS, PagePool } from "./pagePool.js";

/** Every GPU can have a buffer as large as this bound to a shader, without asking for more. */
const LARGEST_BANK = 128 * 1024 * 1024;
/** A small limit is reached in steps too, and not with the first buffer. */
const BANKS = 8;

type Held = {
  readonly pages: Uint32Array;
  readonly points: number;
  readonly start: readonly number[];
  readonly step: readonly number[];
};
/** `list`: what is written into the buffer, of which the first `pages` count. `written`: pages whose box is not known yet, and `pointsIn` of each page how many points it has, if it is one of those. */
export type DrawnPages = {
  readonly buffer: GPUBuffer;
  readonly binding: GPUBindGroup;
  readonly list: Uint32Array<ArrayBuffer>;
  pages: number;
  readonly culled: Culled;
  readonly written: Uint32Array<ArrayBuffer>;
  readonly pointsIn: Uint16Array;
  unmeasured: number;
};

/** The points of the nodes on the GPU, and the list of the pages that are drawn. */
export class GpuPoints {
  readonly bytesPerPoint: number;
  readonly banks: DrawnPages[] = [];
  private readonly buffers: GPUBuffer[] = [];
  private readonly held = new Map<GeometryNode, Held>();
  private readonly pool: PagePool;
  /** Since the last list of pages. */
  hasChanged = false;

  /** `onRefused`: the GPU has no memory left, and what is drawn from now on is wrong. */
  constructor(
    private readonly device: GPUDevice,
    private readonly layout: GPUBindGroupLayout,
    private readonly culling: GpuCull,
    coloured: boolean,
    mostBytes: number,
    private readonly onRefused: () => void,
  ) {
    this.bytesPerPoint = (coloured ? WORDS_WITH_COLOUR : WORDS) * 4;
    const pageBytes = PAGE_POINTS * this.bytesPerPoint;
    const pagesPerBank = Math.max(
      1,
      Math.floor(Math.min(LARGEST_BANK, mostBytes / BANKS) / pageBytes),
    );
    this.pool = new PagePool(
      pagesPerBank,
      Math.ceil(mostBytes / (pagesPerBank * pageBytes)),
      () => this.addBank(),
    );
  }

  /** What a node of so many points takes: whole pages. */
  bytesOf(points: number): number {
    return Math.ceil(points / PAGE_POINTS) * PAGE_POINTS * this.bytesPerPoint;
  }

  placeOf(node: GeometryNode): Held | undefined {
    return this.held.get(node);
  }

  /** False when there is no room. */
  add(
    node: GeometryNode,
    { pieces, points, frame: { start, step } }: Loaded,
  ): boolean {
    const pages = this.pool.take(points);
    if (!pages) return false;
    this.held.set(node, { pages, points, start, step });
    this.hasChanged = true;
    let written = 0;
    for (const piece of pieces)
      if ("words" in piece) written = this.write(pages, written, piece);
    for (let i = 0; i < pages.length; i++)
      this.note(pages[i]!, Math.min(PAGE_POINTS, points - i * PAGE_POINTS));
    return true;
  }

  /** A page can come and go more than once before the next picture: it is in the list once, with what it has now. */
  private note(page: number, points: number): void {
    const { pagesPerBank } = this.pool;
    const bank = this.banks[Math.floor(page / pagesPerBank)]!;
    const at = page % pagesPerBank;
    if (bank.pointsIn[at] === 0) bank.written[bank.unmeasured++] = at;
    bank.pointsIn[at] = points;
  }

  /** Finds out where the points of new pages are, and then which pages are in the picture. */
  cull(pass: GPUComputePassEncoder, view: GPUBindGroup): void {
    for (const bank of this.banks) {
      const { written, pointsIn, culled, unmeasured, pages } = bank;
      for (let i = 0; i < unmeasured; i++) {
        const page = written[i]!;
        written[i] = page | (pointsIn[page]! << 16);
        pointsIn[page] = 0;
      }
      if (unmeasured > 0)
        this.culling.measure(
          pass,
          this.bytesPerPoint / 4,
          culled,
          written,
          unmeasured,
        );
      bank.unmeasured = 0;
      if (pages > 0) this.culling.cull(pass, view, culled, pages);
    }
  }

  /** Writes a piece after those before it. Pages that follow each other, in one bank, are written at once. */
  private write(
    pages: Uint32Array,
    before: number,
    {
      words,
      points,
    }: { readonly words: Uint32Array<ArrayBuffer>; readonly points: number },
  ): number {
    const { pagesPerBank } = this.pool;
    const perPoint = this.bytesPerPoint / 4;
    for (let done = 0; done < points;) {
      const first = Math.floor((before + done) / PAGE_POINTS);
      const within = (before + done) % PAGE_POINTS;
      let next = first + 1;
      while (
        next < pages.length &&
        pages[next] === pages[next - 1]! + 1 &&
        pages[next]! % pagesPerBank !== 0
      )
        next++;
      const count = Math.min(
        points - done,
        (next - first) * PAGE_POINTS - within,
      );
      const page = pages[first]! % pagesPerBank;
      this.device.queue.writeBuffer(
        this.buffers[Math.floor(pages[first]! / pagesPerBank)]!,
        (page * PAGE_POINTS + within) * this.bytesPerPoint,
        words,
        done * perPoint,
        count * perPoint,
      );
      done += count;
    }
    return before + points;
  }

  remove(node: GeometryNode): void {
    const held = this.held.get(node);
    if (!held) return;
    this.held.delete(node);
    this.hasChanged = true;
    this.pool.give(held.pages);
  }

  /**
   * Writes which pages to draw: `nodes` in the order of the table that the shaders read.
   * With `near`, for a pick: only those of nodes that the ray can pick a point of, so that its cost is that of the nodes along the ray.
   * What is drawn has to be listed again then, after the pick has been given to the GPU.
   */
  list(nodes: readonly GeometryNode[], near: NearRay | null = null): void {
    const { pagesPerBank } = this.pool;
    this.hasChanged = false;
    for (const bank of this.banks) bank.pages = 0;
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]!;
      const held = this.held.get(node);
      if (!held || (near && !isNearRay(node.boundingBox, near))) continue;
      for (let i = 0; i < held.pages.length; i++) {
        const number = held.pages[i]!;
        const bank = this.banks[Math.floor(number / pagesPerBank)]!;
        const at = bank.pages++ * 2;
        bank.list[at] = index;
        bank.list[at + 1] =
          (number % pagesPerBank) |
          (Math.min(PAGE_POINTS, held.points - i * PAGE_POINTS) << 16);
      }
    }
    for (const { buffer, list, pages } of this.banks)
      if (pages > 0)
        this.device.queue.writeBuffer(buffer, 0, list, 0, pages * 2);
  }

  destroy(): void {
    for (const buffer of this.buffers) buffer.destroy();
    for (const { buffer, culled } of this.banks)
      for (const each of [buffer, ...culled.buffers]) each.destroy();
  }

  private addBank(): void {
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    this.device.pushErrorScope("out-of-memory");
    const points = this.device.createBuffer({
      label: "points",
      size: this.pool.pagesPerBank * PAGE_POINTS * this.bytesPerPoint,
      usage,
    });
    void this.device.popErrorScope().then(
      (error) => {
        if (error) this.onRefused();
      },
      () => {},
    );
    const buffer = this.device.createBuffer({
      label: "pages",
      size: this.pool.pagesPerBank * 8,
      usage,
    });
    const binding = this.device.createBindGroup({
      layout: this.layout,
      entries: [points, buffer].map((resource, i) => ({
        binding: i,
        resource: { buffer: resource },
      })),
    });
    this.buffers.push(points);
    this.banks.push({
      buffer,
      binding,
      list: new Uint32Array(this.pool.pagesPerBank * 2),
      pages: 0,
      culled: this.culling.hold(points, buffer, this.pool.pagesPerBank),
      written: new Uint32Array(this.pool.pagesPerBank),
      pointsIn: new Uint16Array(this.pool.pagesPerBank),
      unmeasured: 0,
    });
  }
}
