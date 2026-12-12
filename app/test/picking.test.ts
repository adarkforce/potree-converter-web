import * as THREE from "three";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ClickHold,
  CLICK_PX,
  pickWithin,
} from "../src/viewer/camera/navigation.js";
import { GpuPicture, type PictureView } from "../src/viewer/gpu/gpuPicture.js";
import { GpuPoints } from "../src/viewer/gpu/gpuPoints.js";
import type { GpuRenderer } from "../src/viewer/gpu/gpuRenderer.js";
import type { GpuCull } from "../src/viewer/gpu/gpuCull.js";
import { PAGE_POINTS } from "../src/viewer/gpu/pagePool.js";
import type { OpenCloud } from "../src/viewer/openCloud.js";
import type { GeometryNode } from "../src/viewer/nodes/nodeTree.js";
import type { Loaded } from "../src/viewer/nodes/nodePoints.js";
import { isNearRay, type NearRay } from "../src/viewer/picking/nearRay.js";
import { randoms } from "./packedPointsFixture.js";

function rayThrough(
  from: THREE.Vector3,
  to: THREE.Vector3,
  slope: number,
): NearRay {
  const direction = to.clone().sub(from).normalize();
  return {
    x: from.x,
    y: from.y,
    z: from.z,
    dx: direction.x,
    dy: direction.y,
    dz: direction.z,
    slope,
  };
}

describe("isNearRay", () => {
  it("keeps every box with a point that the pick shader could take", () => {
    const next = randoms(7);
    for (let trial = 0; trial < 5000; trial++) {
      const min = new THREE.Vector3(
        next() * 100 - 50,
        next() * 100 - 50,
        next() * 100 - 50,
      );
      const box = new THREE.Box3(min, min.clone().addScalar(0.1 + next() * 20));
      const point = new THREE.Vector3(
        ...[0, 1, 2].map(
          (axis) =>
            box.min.getComponent(axis) +
            next() * (box.max.getComponent(axis) - box.min.getComponent(axis)),
        ),
      );
      const camera = new THREE.Vector3(
        next() * 400 - 200,
        next() * 400 - 200,
        next() * 400 - 200,
      );
      const slope = 0.0005 + next() * 0.02;
      // A ray that passes the point at the most that the shader allows: `slope` times its depth.
      const depth = point.distanceTo(camera);
      const aside = new THREE.Vector3(next() - 0.5, next() - 0.5, next() - 0.5)
        .cross(point.clone().sub(camera))
        .setLength(slope * depth * 0.999);
      expect(
        isNearRay(box, rayThrough(camera, point.clone().add(aside), slope)),
      ).toBe(true);
    }
  });

  it.each([
    { ray: "through it", from: [0, 0, 0], to: [1, 0, 0], near: true },
    { ray: "away from it", from: [0, 0, 0], to: [-1, 0, 0], near: false },
    { ray: "beside it", from: [0, 0, 0], to: [1, 1, 0], near: false },
    {
      ray: "along an axis beside it, with no step in the others",
      from: [0, 5, 0],
      to: [1, 5, 0],
      near: false,
    },
  ] as const)(
    "sees a box with a ray $ray as near: $near",
    ({ from, to, near }) => {
      const box = new THREE.Box3(
        new THREE.Vector3(10, -1, -1),
        new THREE.Vector3(12, 1, 1),
      );
      expect(
        isNearRay(
          box,
          rayThrough(
            new THREE.Vector3(...from),
            new THREE.Vector3(...to),
            0.001,
          ),
        ),
      ).toBe(near);
    },
  );

  describe("for a box two metres long on an axis, and a ray coming at it from 8 metres beyond its end", () => {
    // The ray is 20 along the box's axis, runs back along it, and passes `aside` from its middle on the next axis.
    const onAxes = (axis: number, along: number, aside: number): number[] => {
      const values = [0, 0, 0];
      values[axis] = along;
      values[(axis + 1) % 3] = aside;
      return values;
    };
    const rayAt = (axis: number, aside: number, slope: number): NearRay => {
      const [x, y, z] = onAxes(axis, 20, aside) as [number, number, number];
      const [dx, dy, dz] = onAxes(axis, -1, 0) as [number, number, number];
      return { x, y, z, dx, dy, dz, slope };
    };
    const boxOn = (axis: number): THREE.Box3 => {
      const edge = (along: number) => {
        const values = [1, 1, 1].map((value) => value * along);
        values[axis] = along === 1 ? 12 : 10;
        return new THREE.Vector3(...(values as [number, number, number]));
      };
      return new THREE.Box3(edge(-1), edge(1));
    };

    // The box is widened by a tenth of the distance to its farthest corner: 1.0499 at 2.04 from the axis, 1.0517 at 2.1.
    it.each([0, 1, 2])(
      "is near for a ray that passes just inside the widened box, on axis %i",
      (axis) => {
        expect(isNearRay(boxOn(axis), rayAt(axis, 2.04, 0.1))).toBe(true);
      },
    );

    it.each([0, 1, 2])(
      "is not near for a ray that passes just outside the widened box, on axis %i",
      (axis) => {
        expect(isNearRay(boxOn(axis), rayAt(axis, 2.1, 0.1))).toBe(false);
      },
    );
  });

  describe("for a box of 10 to 12 metres along x and one metre either side of the axis, with no widening", () => {
    const box = new THREE.Box3(
      new THREE.Vector3(10, -1, -1),
      new THREE.Vector3(12, 1, 1),
    );

    it.each([
      { edge: "the top edge", y: 1, z: 0 },
      { edge: "the bottom edge", y: -1, z: 0 },
      { edge: "the near side edge", y: 0, z: 1 },
      { edge: "the far side edge", y: 0, z: -1 },
    ])("is near for a ray along x that runs on $edge", ({ y, z }) => {
      expect(
        isNearRay(box, { x: 0, y, z, dx: 1, dy: 0, dz: 0, slope: 0 }),
      ).toBe(true);
    });

    it.each([10, 12])(
      "is near for a ray along y that runs on the face at %i metres",
      (x) => {
        expect(
          isNearRay(box, { x, y: -5, z: 0, dx: 0, dy: 1, dz: 0, slope: 0 }),
        ).toBe(true);
      },
    );

    it("is near for a ray that only touches a corner of the box", () => {
      expect(
        isNearRay(box, { x: 0, y: 0, z: 0, dx: 10, dy: 1, dz: 1, slope: 0 }),
      ).toBe(true);
    });
  });
});

describe("GpuPoints.list for a pick", () => {
  beforeAll(() => {
    (globalThis as Record<string, unknown>).GPUBufferUsage ??= {
      STORAGE: 0x80,
      COPY_DST: 0x8,
    };
  });

  function gpuPoints(): GpuPoints {
    const device = {
      createBuffer: () => ({ destroy() {} }),
      createBindGroup: () => ({}),
      pushErrorScope() {},
      popErrorScope: () => Promise.resolve(null),
      queue: { writeBuffer() {} },
    } as unknown as GPUDevice;
    const culling = { hold: () => ({ buffers: [] }) } as unknown as GpuCull;
    return new GpuPoints(
      device,
      {} as GPUBindGroupLayout,
      culling,
      false,
      1 << 26,
      () => {},
    );
  }

  function nodeIn(x: number): GeometryNode {
    return {
      boundingBox: new THREE.Box3(
        new THREE.Vector3(x, 0, 0),
        new THREE.Vector3(x + 1, 1, 1),
      ),
    } as unknown as GeometryNode;
  }

  const pages = (points: GpuPoints) =>
    points.banks.reduce((sum, bank) => sum + bank.pages, 0);

  /** Four nodes of three pages each, a metre wide and ten apart along x. */
  const fourNodes = () => {
    const points = gpuPoints();
    const nodes = [0, 10, 20, 30].map(nodeIn);
    for (const node of nodes)
      points.add(node, {
        pieces: [],
        points: 3 * PAGE_POINTS,
        frame: {
          start: [0, 0, 0],
          step: [1, 1, 1],
        } as unknown as Loaded["frame"],
      });
    return { points, nodes };
  };
  /** Down the y axis through the node at 10: the others are metres away. */
  const RAY = { x: 10.5, y: 100, z: 0.5, dx: 0, dy: -1, dz: 0, slope: 0.001 };

  it("lists the 12 pages of all the nodes without a ray", () => {
    const { points, nodes } = fourNodes();
    points.list(nodes);
    expect(pages(points)).toBe(12);
  });

  it("lists only the 3 pages of the node on the ray", () => {
    const { points, nodes } = fourNodes();
    points.list(nodes, RAY);
    const listed = points.banks.flatMap((bank) =>
      [...bank.list.subarray(0, bank.pages * 2)].filter((_, i) => i % 2 === 0),
    );
    expect(listed).toEqual([1, 1, 1]);
  });

  it("lists all the pages again after a ray", () => {
    const { points, nodes } = fourNodes();
    points.list(nodes, RAY);
    points.list(nodes);
    expect(pages(points)).toBe(12);
  });
});

describe("GpuPicture.tableToPick", () => {
  function setUp() {
    const tableFor = vi.fn((_most: number) => null);
    const open = {
      onGpu: { tableFor, points: {} },
      cloud: { material: { elevationRange: [0, 1], intensityRange: [0, 1] } },
    } as unknown as OpenCloud;
    const gpu = {
      time: null,
      measured: 0,
      idle: true,
      busy: false,
      doneAt: 0,
      canvas: {},
      draw() {},
    } as unknown as GpuRenderer;
    const view = (moving: boolean): PictureView => ({
      camera: new THREE.PerspectiveCamera(),
      display: { colour: "elevation", pointSize: 1, eyeDomeLighting: false },
      moving,
      now: 0,
      pixelRatio: 1,
      wake() {},
    });
    return { picture: new GpuPicture(() => 2e6), tableFor, open, gpu, view };
  }

  it("after a moving frame, picks among the nodes of the picture at rest", () => {
    const { picture, tableFor, open, gpu, view } = setUp();
    picture.draw(gpu, open, view(true));
    expect(tableFor).toHaveBeenLastCalledWith(2e6);
    picture.tableToPick(open);
    expect(tableFor).toHaveBeenLastCalledWith(Infinity);
  });

  it("at rest, picks among what is on screen, and fills nothing", () => {
    const { picture, tableFor, open, gpu, view } = setUp();
    picture.draw(gpu, open, view(false));
    const calls = tableFor.mock.calls.length;
    expect(picture.tableToPick(open)).toBeNull();
    expect(tableFor.mock.calls.length).toBe(calls);
  });
});

describe("pickWithin", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("takes the GPU's answer when it comes in time, even when it is nothing, and never searches the samples then", async () => {
    vi.useFakeTimers();
    const late = vi.fn(() => "samples");
    const answer = pickWithin(Promise.resolve(null), 150, late);
    await vi.advanceTimersByTimeAsync(400);
    expect(await answer).toBeNull();
    expect(late).not.toHaveBeenCalled();
  });

  it("searches the samples only when the GPU is late, once, and takes their answer rather than nothing", async () => {
    vi.useFakeTimers();
    const late = vi.fn(() => "samples");
    const answer = pickWithin(
      new Promise<string>((resolve) => {
        setTimeout(resolve, 400, "gpu");
      }),
      150,
      late,
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(late).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(await answer).toBe("samples");
    expect(late).toHaveBeenCalledTimes(1);
  });

  it("takes a pick that fails for nothing there", async () => {
    expect(
      await pickWithin(Promise.reject(new Error("lost")), 150, () => "samples"),
    ).toBeNull();
  });

  it("takes a search of the samples that fails for nothing there", async () => {
    vi.useFakeTimers();
    const answer = pickWithin(new Promise<string>(() => {}), 150, () => {
      throw new Error("gone");
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(await answer).toBeNull();
  });
});

describe("GpuRenderer.pick", () => {
  const drawn = {
    nodes: [],
    corners: new Float64Array(0),
    floats: new Float32Array(0),
    origin: { x: 0, y: 0, z: 0 },
    version: 1,
  };
  const question = {
    direction: [0, 0, -1],
    tolerance: 0.001,
    pointSize: 1,
    leastRadius: 0,
    mostRadius: 0,
    sameSurface: 0.1,
  };

  /** A renderer whose private fields are as the constructor and the last draw would leave them. */
  async function rendererAsking(
    ask: () => Promise<null>,
  ): Promise<GpuRenderer> {
    const { GpuRenderer } = await import("../src/viewer/gpu/gpuRenderer.js");
    return Object.assign(Object.create(GpuRenderer.prototype) as object, {
      ended: false,
      tableShown: drawn,
      versionShown: 1,
      table: { nodes: {}, corners: {} },
      pipelines: { 3: { pick: { ask } }, 4: { pick: { ask } } },
      writeCorners: () => {},
    }) as unknown as GpuRenderer;
  }

  it("gives the pick only the ray's pages, and lists every page again before it waits for the answer", async () => {
    const order: string[] = [];
    let answer: (value: null) => void = () => {};
    const renderer = await rendererAsking(() => {
      order.push("ask");
      return new Promise<null>((resolve) => {
        answer = resolve;
      });
    });
    const points = {
      bytesPerPoint: 12,
      hasChanged: false,
      list: (_nodes: unknown, near?: NearRay) => {
        order.push(near ? "ray" : "all");
      },
    };
    const picked = renderer.pick(
      new THREE.PerspectiveCamera(),
      question as never,
      points as never,
      drawn as never,
    );
    expect(order).toEqual(["ray", "ask", "all"]);
    answer(null);
    expect(await picked).toBeNull();
  });

  it("picks among the table on screen when it is given none, as at rest", async () => {
    const ask = vi.fn(() => Promise.resolve(null));
    const renderer = await rendererAsking(ask);
    const points = { bytesPerPoint: 12, hasChanged: false, list: () => {} };
    await renderer.pick(
      new THREE.PerspectiveCamera(),
      question as never,
      points as never,
      null,
    );
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe("GpuRenderer.pick, what it asks for and what it makes of the answer", () => {
  const boxes = [
    new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 1)),
    new THREE.Box3(
      new THREE.Vector3(10, 20, 30),
      new THREE.Vector3(11, 21, 31),
    ),
  ];
  /** Two nodes of 12 words each: the step along each axis is the first three of them. */
  const tableOf = () => {
    const floats = new Float32Array(12 * 3);
    floats.set([1, 1, 1], 0);
    floats.set([0.5, 0.25, 0.125], 12);
    return {
      nodes: boxes.map((boundingBox) => ({ boundingBox })),
      corners: Float64Array.from([0, 0, 0, 10, 20, 30, 99, 99, 99]),
      floats,
      origin: { x: 1, y: 2, z: 3 },
      version: 4,
    };
  };
  const question = {
    direction: [0, 0, -1],
    tolerance: 0.001,
    pointSize: 1,
    leastRadius: 0.3,
    mostRadius: 0.2,
    sameSurface: 0.1,
  };

  async function setUp(
    over: { ended?: boolean; shown?: unknown; versionShown?: number } = {},
  ) {
    const { GpuRenderer } = await import("../src/viewer/gpu/gpuRenderer.js");
    const drawn = tableOf();
    const answers: { node: number; steps: number[] }[] = [];
    const ask = vi.fn(() => Promise.resolve(answers[0] ?? null));
    const writeTable = vi.fn();
    const writeCorners = vi.fn();
    const table = { nodes: {}, corners: {} };
    const renderer = Object.assign(
      Object.create(GpuRenderer.prototype) as object,
      {
        ended: over.ended ?? false,
        tableShown: "shown" in over ? over.shown : drawn,
        versionShown: over.versionShown ?? 4,
        table,
        pipelines: { 3: { pick: { ask } }, 4: { pick: { ask } } },
        writeTable,
        writeCorners,
      },
    ) as unknown as GpuRenderer;
    const lists: unknown[][] = [];
    const points = {
      bytesPerPoint: 12,
      hasChanged: false,
      list: (...args: unknown[]) => lists.push(args),
    };
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(10, 20, 30);
    const pick = (toPick: unknown = drawn, asked: object = question) =>
      renderer.pick(camera, asked as never, points as never, toPick as never);
    return {
      pick,
      drawn,
      answers,
      ask,
      writeTable,
      writeCorners,
      table,
      points,
      lists,
      camera,
    };
  }

  it("answers nothing when the renderer has ended", async () => {
    const { pick } = await setUp({ ended: true });
    expect(await pick()).toBeNull();
  });

  it("asks the pick shader nothing when the renderer has ended", async () => {
    const { pick, ask } = await setUp({ ended: true });
    await pick();
    expect(ask).not.toHaveBeenCalled();
  });

  it("answers nothing when no table is on screen and none is given", async () => {
    const { pick } = await setUp({ shown: null });
    expect(await pick(null)).toBeNull();
  });

  it("asks the pick shader nothing when no table is on screen and none is given", async () => {
    const { pick, ask } = await setUp({ shown: null });
    await pick(null);
    expect(ask).not.toHaveBeenCalled();
  });

  it("writes the table again for one that is not the one on screen", async () => {
    const { pick, writeTable, drawn, points } = await setUp({
      shown: tableOf(),
    });
    await pick();
    expect(writeTable).toHaveBeenCalledWith(drawn, points);
  });

  it("writes the table again when its version is not the one on screen", async () => {
    const { pick, writeTable } = await setUp({ versionShown: 3 });
    await pick();
    expect(writeTable).toHaveBeenCalledTimes(1);
  });

  it("writes the table again when nodes have come or gone on the GPU", async () => {
    const { pick, writeTable, points } = await setUp();
    points.hasChanged = true;
    await pick();
    expect(writeTable).toHaveBeenCalledTimes(1);
  });

  it("does not write the table again when it is the one on screen, as it is", async () => {
    const { pick, writeTable } = await setUp();
    await pick();
    expect(writeTable).not.toHaveBeenCalled();
  });

  it("writes the corners seen from the camera", async () => {
    const { pick, writeCorners, drawn, camera } = await setUp();
    await pick();
    expect(writeCorners).toHaveBeenCalledWith(drawn, camera.position);
  });

  it("asks the pick shader with the nodes and corners that it keeps for it", async () => {
    const { pick, ask, table, points } = await setUp();
    await pick();
    expect(ask).toHaveBeenCalledWith(
      question,
      table.nodes,
      table.corners,
      points,
    );
  });

  it("gives the ray of the pick, from the camera in the coordinates of the boxes, and the widest radius as its slope", async () => {
    const { pick, lists, drawn } = await setUp();
    await pick();
    expect(lists[0]).toEqual([
      drawn.nodes,
      { x: 9, y: 18, z: 27, dx: 0, dy: 0, dz: -1, slope: 0.3 },
    ]);
  });

  it("gives the largest of the tolerance and the radii as the slope, when that is the greatest radius", async () => {
    const { pick, lists, drawn } = await setUp();
    await pick(drawn, { ...question, mostRadius: 0.7 });
    expect((lists[0]![1] as { slope: number }).slope).toBe(0.7);
  });

  it("makes the point of the answer from the corner of its node and its steps, and gives the box of the node", async () => {
    const { pick, answers } = await setUp();
    answers.push({ node: 1, steps: [2, 3, 4] });
    const picked = (await pick())!;
    expect([picked.point.toArray(), picked.box]).toEqual([
      [11, 20.75, 30.5],
      boxes[1],
    ]);
  });

  it("gives no box when the answer is for a node that the table did not have", async () => {
    const { pick, answers } = await setUp();
    answers.push({ node: 2, steps: [2, 3, 4] });
    expect((await pick())!.box).toBeNull();
  });

  it("makes the point from the table as it was when it asked, not as it is when the answer comes", async () => {
    const { pick, answers, ask, drawn } = await setUp();
    answers.push({ node: 1, steps: [2, 3, 4] });
    ask.mockImplementationOnce(() => {
      drawn.corners.fill(0);
      drawn.floats.fill(0);
      drawn.nodes.length = 0;
      return Promise.resolve(answers[0]!);
    });
    const picked = (await pick())!;
    expect([picked.point.toArray(), picked.box]).toEqual([
      [11, 20.75, 30.5],
      boxes[1],
    ]);
  });
});

describe("ClickHold", () => {
  const measuring = () => {
    const hold = new ClickHold();
    hold.press({ x: 100, y: 100 }, true);
    return hold;
  };

  it("in measure mode, does not turn the view for a press that moves CLICK_PX or less", () => {
    const hold = measuring();
    expect([
      hold.lets({ x: 103, y: 102 }),
      hold.lets({ x: 100 + CLICK_PX, y: 100 }),
    ]).toEqual([false, false]);
  });

  it("in measure mode, turns the view once a press moves more than CLICK_PX", () => {
    expect(measuring().lets({ x: 101 + CLICK_PX, y: 100 })).toBe(true);
  });

  it("in measure mode, goes on turning when a drag comes back to where it began", () => {
    const hold = measuring();
    hold.lets({ x: 101 + CLICK_PX, y: 100 });
    expect(hold.lets({ x: 100, y: 100 })).toBe(true);
  });

  it("otherwise turns at once", () => {
    const hold = new ClickHold();
    hold.press({ x: 100, y: 100 }, false);
    expect(hold.lets({ x: 101, y: 100 })).toBe(true);
  });
});
