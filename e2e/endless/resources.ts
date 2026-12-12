import type { Page } from "@playwright/test";

/** What the page holds at one moment. */
export type Resources = {
  /** JavaScript's memory, with the workers' and every array. */
  readonly memory: number;
  readonly gpuBuffers: number;
  readonly gpuTextures: number;
  readonly workers: number;
  /** Nodes whose place and size are known. */
  readonly knownNodes: number;
  /** Nodes whose points are in memory. */
  readonly loadedNodes: number;
  readonly drawnNodes: number;
  readonly drawnPoints: number;
};

type Counted = { buffers: number; textures: number; workers: number };
type Node = {
  readonly geometry: unknown;
  readonly children: readonly (Node | null)[];
};
/** The viewer that main.ts leaves on the window, as far as this file reads it. */
type ViewerOnPage = {
  readonly shown: {
    readonly open: {
      readonly drawn: readonly { readonly numPoints: number }[];
      readonly cloud: {
        readonly position: {
          readonly x: number;
          readonly y: number;
          readonly z: number;
        };
        readonly pcoGeometry: { readonly root: Node };
      };
    };
  } | null;
  readonly navigation: {
    goTo(target: unknown, position: unknown, animated: boolean): void;
  };
  readonly camera: {
    readonly position: {
      clone(): { set(x: number, y: number, z: number): unknown };
    };
  };
};
export type Window = typeof globalThis & {
  viewer: ViewerOnPage;
  counted: Counted;
};

/** Chrome measures a page's memory only when asked, and at once only with this flag. */
export const MEASURING = ["--enable-blink-features=ForceEagerMeasureMemory"];

/** Before the page loads: counts what it takes on the GPU, and its workers. */
export async function countResources(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const counted = { buffers: 0, textures: 0, workers: 0 };
    Object.assign(window, { counted });
    const sizes = new WeakMap<object, number>();
    const setSize = (
      kind: "buffers" | "textures",
      object: object | null,
      bytes: number,
    ) => {
      if (!object) return;
      counted[kind] += bytes - (sizes.get(object) ?? 0);
      sizes.set(object, bytes);
    };
    const gl = WebGL2RenderingContext.prototype;
    const countOnCall = (
      name: string,
      count: (context: WebGL2RenderingContext, values: unknown[]) => void,
    ) => {
      const methods = gl as unknown as Record<
        string,
        (...values: unknown[]) => unknown
      >;
      const original = methods[name]!;
      methods[name] = function (
        this: WebGL2RenderingContext,
        ...values: unknown[]
      ) {
        count(this, values);
        return original.apply(this, values);
      };
    };
    if ("GPUDevice" in window) {
      const { createBuffer } = GPUDevice.prototype;
      GPUDevice.prototype.createBuffer = function (
        this: GPUDevice,
        description,
      ) {
        const buffer = createBuffer.call(this, description);
        setSize("buffers", buffer, description.size);
        return buffer;
      };
      const { destroy } = GPUBuffer.prototype;
      GPUBuffer.prototype.destroy = function (this: GPUBuffer) {
        setSize("buffers", this, 0);
        return destroy.call(this);
      };
    }
    const pixelBytes = (format: unknown) =>
      format === gl.RGBA32F ? 16 : format === gl.RGBA16F ? 8 : 4;
    countOnCall("bufferData", (context, [target, data]) => {
      const bound = context.getParameter(
        target === gl.ELEMENT_ARRAY_BUFFER
          ? gl.ELEMENT_ARRAY_BUFFER_BINDING
          : gl.ARRAY_BUFFER_BINDING,
      );
      setSize(
        "buffers",
        bound,
        typeof data === "number" ? data : (data as ArrayBufferView).byteLength,
      );
    });
    countOnCall("deleteBuffer", (_, [buffer]) =>
      setSize("buffers", buffer as object, 0),
    );
    countOnCall("texStorage2D", (context, [, , format, width, height]) => {
      setSize(
        "textures",
        context.getParameter(gl.TEXTURE_BINDING_2D),
        (width as number) * (height as number) * pixelBytes(format),
      );
    });
    countOnCall("texImage2D", (context, values) => {
      if (values.length >= 9)
        setSize(
          "textures",
          context.getParameter(gl.TEXTURE_BINDING_2D),
          (values[3] as number) * (values[4] as number) * pixelBytes(values[2]),
        );
    });
    countOnCall("deleteTexture", (_, [texture]) =>
      setSize("textures", texture as object, 0),
    );
    countOnCall("renderbufferStorage", (context, [, , width, height]) =>
      setSize(
        "textures",
        context.getParameter(gl.RENDERBUFFER_BINDING),
        (width as number) * (height as number) * 4,
      ),
    );
    countOnCall("deleteRenderbuffer", (_, [buffer]) =>
      setSize("textures", buffer as object, 0),
    );

    window.Worker = class extends Worker {
      private ended = false;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        counted.workers++;
      }
      override terminate(): void {
        if (!this.ended) counted.workers--;
        this.ended = true;
        super.terminate();
      }
    };
  });
}

export async function resourcesOf(page: Page): Promise<Resources> {
  return page.evaluate(async () => {
    const { viewer, counted } = window as unknown as Window;
    const { cloud, drawn } = viewer.shown!.open;
    const nodes: Node[] = [cloud.pcoGeometry.root];
    for (const node of nodes)
      for (const child of node.children) if (child) nodes.push(child);
    // Only Chromium measures a page's memory.
    const measure = (
      performance as unknown as {
        measureUserAgentSpecificMemory?(): Promise<{ bytes: number }>;
      }
    ).measureUserAgentSpecificMemory;
    return {
      memory: measure ? (await measure.call(performance)).bytes : Number.NaN,
      gpuBuffers: counted.buffers,
      gpuTextures: counted.textures,
      workers: counted.workers,
      knownNodes: nodes.length,
      loadedNodes: nodes.filter(({ geometry }) => geometry).length,
      drawnNodes: drawn.length,
      drawnPoints: drawn.reduce((sum, { numPoints }) => sum + numPoints, 0),
    };
  });
}
