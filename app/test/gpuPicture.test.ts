import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GpuPicture, type PictureView } from "../src/viewer/gpu/gpuPicture.js";
import { GpuPace } from "../src/viewer/gpu/gpuPace.js";
import type { GpuRenderer } from "../src/viewer/gpu/gpuRenderer.js";
import type { OpenCloud } from "../src/viewer/openCloud.js";
import { BACKGROUND } from "../src/viewer/backends/drawingBackend.js";
import {
  ELEVATION_STOPS,
  INTENSITY_STOPS,
  paletteOf,
} from "../src/viewer/appearance/colours.js";

afterEach(() => vi.restoreAllMocks());

/** `start`: the points of a first moving frame, for each GPU in turn. */
function setUp(start: number | (() => number) = 2e6) {
  const table = { version: 1, points: 7 };
  const tables: unknown[] = [table];
  const tableFor = vi.fn((_most: number) => tables[0] ?? null);
  const points = {};
  const material = {
    elevationRange: [0, 1],
    intensityRange: [0, 65535],
  };
  const open = {
    onGpu: { tableFor, points },
    cloud: { material },
  } as unknown as OpenCloud;
  const draw = vi.fn();
  const wake = vi.fn();
  const gpu = {
    time: null as number | null,
    measured: 0,
    measuredStill: false,
    pointsDrawn: 0,
    idle: true,
    busy: false,
    doneAt: 0,
    canvas: { hidden: true },
    draw,
  };
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  const view = (more: Partial<PictureView> = {}): PictureView => ({
    camera,
    display: { colour: "elevation", pointSize: 2, eyeDomeLighting: false },
    moving: false,
    now: 1000,
    pixelRatio: 1,
    wake,
    ...more,
  });
  const picture = new GpuPicture(
    typeof start === "number" ? () => start : start,
  );
  const render = (more: Partial<PictureView> = {}) =>
    picture.draw(gpu as unknown as GpuRenderer, open, view(more));
  return {
    picture,
    table,
    tables,
    tableFor,
    points,
    material,
    draw,
    wake,
    gpu,
    camera,
    render,
    open,
  };
}

describe("GpuPicture, what it gives the GPU", () => {
  it("draws the table, with the colours and sizes of the display, and shows the canvas", () => {
    const { render, draw, table, points, gpu, camera } = setUp();
    render({
      pixelRatio: 2,
      display: { colour: "elevation", pointSize: 3, eyeDomeLighting: false },
    });
    expect(draw).toHaveBeenCalledWith(
      {
        camera,
        mode: "elevation",
        pointSize: 3,
        leastRadius: 4.5,
        mostRadius: 25,
        eyeDome: null,
        elevation: [0, 1],
        intensity: [0, 65535],
        palette: paletteOf(ELEVATION_STOPS),
        resolution: 1,
        background: BACKGROUND,
        still: true,
      },
      table,
      points,
    );
    expect(gpu.canvas.hidden).toBe(false);
  });

  it("gives the intensity colours for the intensity mode", () => {
    const { render, draw } = setUp();
    render({
      display: { colour: "intensity", pointSize: 1, eyeDomeLighting: false },
    });
    expect(draw.mock.calls[0]![0]).toMatchObject({
      mode: "intensity",
      palette: paletteOf(INTENSITY_STOPS),
    });
  });

  it("gives an eye-dome of 0.4 and 1.2 pixels, for each pixel of the screen, when the display has one", () => {
    const { render, draw } = setUp();
    render({
      pixelRatio: 2,
      display: { colour: "elevation", pointSize: 1, eyeDomeLighting: true },
    });
    expect(draw.mock.calls[0]![0].eyeDome).toEqual({
      strength: 0.4,
      radius: 2.4,
    });
  });

  it("says that the picture is of a moving camera while it moves", () => {
    const { render, draw } = setUp();
    render({ moving: true });
    expect(draw.mock.calls[0]![0].still).toBe(false);
  });

  it("counts the points of the table that it drew", () => {
    const { render, picture } = setUp();
    render();
    expect(picture.points).toBe(7);
  });

  it("counts no points when there is no table", () => {
    const { render, picture, tables } = setUp();
    tables.length = 0;
    render();
    expect(picture.points).toBe(0);
  });

  it("asks for the careful number while moving, and all the points at rest", () => {
    const { render, tableFor } = setUp(1.5e6);
    render({ moving: true });
    render({ moving: false });
    expect(tableFor.mock.calls.map(([most]) => most)).toEqual([
      1.5e6,
      Infinity,
    ]);
  });
});

describe("GpuPicture at rest", () => {
  it("draws nothing again when nothing has changed", () => {
    const { render, draw } = setUp();
    render();
    render({ now: 5000 });
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      change: "the table",
      apply: ({ table }: ReturnType<typeof setUp>) => (table.version = 2),
    },
    {
      change: "the lowest elevation",
      apply: ({ material }: ReturnType<typeof setUp>) =>
        (material.elevationRange[0] = -1),
    },
    {
      change: "the highest elevation",
      apply: ({ material }: ReturnType<typeof setUp>) =>
        (material.elevationRange[1] = 2),
    },
    {
      change: "the lowest intensity",
      apply: ({ material }: ReturnType<typeof setUp>) =>
        (material.intensityRange[0] = 5),
    },
    {
      change: "the highest intensity",
      apply: ({ material }: ReturnType<typeof setUp>) =>
        (material.intensityRange[1] = 100),
    },
    {
      change: "the near plane",
      apply: ({ camera }: ReturnType<typeof setUp>) => (camera.near = 0.5),
    },
  ])("draws again when $change has changed", ({ apply }) => {
    const f = setUp();
    f.render();
    apply(f);
    f.render({ now: 5000 });
    expect(f.draw).toHaveBeenCalledTimes(2);
  });

  it("draws a first picture even when it has the version and ranges that nothing has", () => {
    const { render, draw, material, camera } = setUp();
    material.elevationRange = [0, 0];
    material.intensityRange = [0, 0];
    camera.near = 0;
    render();
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("draws at rest what a moving frame waited for, after a picture at rest of the same table", () => {
    const { render, draw, gpu } = setUp();
    render();
    gpu.idle = false;
    render({ moving: true });
    gpu.idle = true;
    render({ now: 5000 });
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it("draws at once, not 100 ms later, after it has been told to forget", () => {
    const { render, draw, gpu, picture } = setUp();
    render({ now: 1000 });
    gpu.doneAt = 1000;
    picture.forget();
    render({ now: 1010 });
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it("does not count pictures at rest among the moving frames that a measured one is followed by", () => {
    const { render, draw, gpu, table } = setUp();
    gpu.time = 5;
    gpu.measured = 1;
    gpu.pointsDrawn = 1e6;
    render({ moving: true });
    for (let i = 0; i < 31; i++) {
      table.version = 2 + i;
      gpu.doneAt = 1000 + 200 * i;
      render({ now: 1200 + 200 * i });
    }
    gpu.idle = false;
    draw.mockClear();
    render({ moving: true });
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("draws again after it has been told to forget", () => {
    const { render, draw, picture } = setUp();
    render();
    picture.forget();
    render({ now: 5000 });
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it("draws every moving frame, changed or not", () => {
    const { render, draw } = setUp();
    render({ moving: true });
    render({ moving: true });
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it("waits, and asks for another frame, while the GPU is busy", () => {
    const { render, draw, wake, gpu } = setUp();
    gpu.idle = false;
    render();
    expect([draw.mock.calls.length, wake.mock.calls.length]).toEqual([0, 1]);
  });

  it("waits for 100 ms after the last picture when something arrives", () => {
    const { render, draw, wake, table, gpu } = setUp();
    render({ now: 1000 });
    gpu.doneAt = 1000;
    table.version = 2;
    render({ now: 1099 });
    expect([draw.mock.calls.length, wake.mock.calls.length]).toEqual([1, 1]);
  });

  it("draws what arrives 100 ms after the last picture", () => {
    const { render, draw, table, gpu } = setUp();
    render({ now: 1000 });
    gpu.doneAt = 1000;
    table.version = 2;
    render({ now: 1100 });
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it("waits for 100 ms also after a picture with no table", () => {
    const { render, draw, tables, table, wake, gpu } = setUp();
    tables.length = 0;
    render({ now: 1000 });
    gpu.doneAt = 1000;
    tables.push(table);
    render({ now: 1050 });
    expect([draw.mock.calls.length, wake.mock.calls.length]).toEqual([1, 1]);
  });

  it("waits for twice as long as the last picture took when that was 100 ms: 200 ms", () => {
    const { render, draw, wake, table, gpu } = setUp();
    gpu.time = 100;
    gpu.measured = 1;
    gpu.measuredStill = true;
    gpu.pointsDrawn = 1e6;
    render({ now: 1000 });
    gpu.doneAt = 1000;
    table.version = 2;
    render({ now: 1199 });
    expect([draw.mock.calls.length, wake.mock.calls.length]).toEqual([1, 1]);
  });

  it("does not wait for the GPU after a moving frame", () => {
    const { render, draw, table, gpu } = setUp();
    render({ moving: true });
    gpu.doneAt = 1000;
    table.version = 2;
    render({ moving: false, now: 1001 });
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it("gives the table of the picture at rest to pick from before anything is drawn", () => {
    const { picture, table, open } = setUp();
    expect(picture.tableToPick(open)).toBe(table);
  });

  it("gives no table to pick from after a picture at rest, as the one on screen is that", () => {
    const { render, picture, open } = setUp();
    render({ moving: false });
    expect(picture.tableToPick(open)).toBeNull();
  });

  it("gives the table of all the points at rest to pick from after a moving frame", () => {
    const { render, picture, table, tableFor, open } = setUp();
    render({ moving: false });
    render({ moving: true });
    tableFor.mockClear();
    expect([picture.tableToPick(open), tableFor.mock.calls]).toEqual([
      table,
      [[Infinity]],
    ]);
  });

  it("gives no table to pick from a cloud that is not on the GPU", () => {
    const { picture } = setUp();
    expect(
      picture.tableToPick({ onGpu: undefined } as unknown as OpenCloud),
    ).toBeNull();
  });
});

describe("GpuPicture while moving", () => {
  it("waits for an idle GPU for the first frame, to measure it", () => {
    const { render, draw, wake, gpu } = setUp();
    gpu.idle = false;
    render({ moving: true });
    expect([draw.mock.calls.length, wake.mock.calls.length]).toEqual([0, 1]);
  });

  it("draws at rest what a moving frame waited for, when the table has the same version", () => {
    const { render, draw, gpu } = setUp();
    gpu.idle = false;
    render({ moving: true });
    gpu.idle = true;
    render({ moving: false });
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("gives 30 frames to a GPU that is busy after one that it measured, and waits for it to be idle at the 31st", () => {
    const { render, draw, wake, gpu } = setUp();
    gpu.time = 5;
    gpu.measured = 1;
    gpu.pointsDrawn = 1e6;
    gpu.idle = false;
    for (let i = 0; i < 31; i++) render({ moving: true });
    expect([draw.mock.calls.length, wake.mock.calls.length]).toEqual([30, 1]);
  });

  it("waits for a GPU that has two frames under way", () => {
    const { render, draw, gpu } = setUp();
    gpu.time = 5;
    gpu.measured = 1;
    gpu.pointsDrawn = 1e6;
    gpu.busy = true;
    render({ moving: true });
    expect(draw).not.toHaveBeenCalled();
  });
});

describe("GpuPicture and what the GPU measured", () => {
  it("gives the pace a moving frame once, however many ticks see it", () => {
    const add = vi.spyOn(GpuPace.prototype, "add");
    const { render, gpu } = setUp();
    gpu.time = 5;
    gpu.measured = 1;
    gpu.pointsDrawn = 1e6;
    render({ moving: true });
    render({ moving: true });
    render({ moving: true });
    expect(add.mock.calls).toEqual([[5, 1e6]]);
  });

  it("gives the pace a picture at rest as one, once", () => {
    const addAtRest = vi.spyOn(GpuPace.prototype, "addAtRest");
    const { render, gpu } = setUp();
    gpu.time = 40;
    gpu.measured = 1;
    gpu.measuredStill = true;
    gpu.pointsDrawn = 2e6;
    render({ moving: true });
    render({ moving: true });
    expect(addAtRest.mock.calls).toEqual([[40, 2e6]]);
  });

  it("gives the pace nothing before the GPU has measured a frame", () => {
    const add = vi.spyOn(GpuPace.prototype, "add");
    const { render, gpu } = setUp();
    gpu.measured = 1;
    render({ moving: true });
    expect(add).not.toHaveBeenCalled();
  });

  it("starts the pace again with what another GPU can draw", () => {
    const starts = [1e6, 3e6];
    const { render, picture, tableFor, gpu, open } = setUp(() =>
      starts.shift()!,
    );
    render({ moving: true });
    const other = { ...gpu, canvas: { hidden: true }, draw: vi.fn() };
    picture.draw(other as unknown as GpuRenderer, open, {
      camera: new THREE.PerspectiveCamera(),
      display: { colour: "elevation", pointSize: 1, eyeDomeLighting: false },
      moving: true,
      now: 0,
      pixelRatio: 1,
      wake() {},
    });
    expect(tableFor.mock.calls.map(([most]) => most)).toEqual([1e6, 3e6]);
  });
});
