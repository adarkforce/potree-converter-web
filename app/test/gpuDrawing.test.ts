import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GpuDrawing } from "../src/viewer/gpu/gpuDrawing.js";
import { NodeChooser } from "../src/viewer/nodes/nodeChooser.js";
import type { GeometryNode, NodeTree } from "../src/viewer/nodes/nodeTree.js";
import { randoms } from "./packedPointsFixture.js";
import { octree } from "./octreeFixture.js";

describe("GpuDrawing", () => {
  it("draws what is large now when the GPU cannot draw all of it, also when the nodes are the same", () => {
    const { root } = octree(3, randoms(6), 1);
    const cloud = new THREE.Object3D();
    const points = { placeOf: () => null };
    const parts = {
      gpu: { holdPoints: () => points, canvas: { height: 1000 } },
      cloud,
      tree: { root },
      memory: { touch() {}, freeMemory() {} },
      loader: { enqueue() {}, loadQueued() {} },
      spacing: { radiusOf: () => 1 },
      coloured: false,
      mostBytes: 1,
      leastSpacing: undefined,
    };
    const drawing = new GpuDrawing(
      parts as unknown as ConstructorParameters<typeof GpuDrawing>[0],
    );
    const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 1e5);
    const seenFrom = (x: number) => {
      camera.position.set(x, 32, 32);
      camera.up.set(0, 0, 1);
      camera.lookAt(32, 32, 32);
      camera.updateMatrixWorld();
      drawing.choose({
        camera,
        ahead: null,
        destination: null,
        points: 1e9,
        moving: true,
      });
      const { nodes } = drawing.tableFor(100_000)!;
      const finest = nodes
        .filter(({ level }) => level === 3)
        .map(({ boundingBox }) => boundingBox.min.x);
      return {
        drawn: drawing.drawn.length,
        count: nodes.length,
        middle: finest.reduce((sum, value) => sum + value, 0) / finest.length,
      };
    };
    const [left, right] = [seenFrom(-100), seenFrom(164)];
    expect([left.drawn, right.drawn]).toEqual([585, 585]);
    expect([left.count, right.count]).toEqual([100, 100]);
    expect(left.middle).toBeLessThan(16);
    expect(right.middle).toBeGreaterThan(40);
  });
});

describe("GpuDrawing while it looks ahead", () => {
  const { root, all } = octree(4, randoms(11), 0.7);
  for (const node of all)
    if (node.level >= 3) (node as { loaded: boolean }).loaded = false;
  const aim = (
    camera: THREE.PerspectiveCamera,
    from: readonly [number, number, number],
    to: readonly [number, number, number],
  ) => {
    camera.position.set(...from);
    camera.up.set(0, 0, 1);
    camera.lookAt(...to);
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  };
  const [camera, ahead] = [
    new THREE.PerspectiveCamera(50, 1.5, 0.1, 1e5),
    new THREE.PerspectiveCamera(20, 1.5, 0.1, 1e5),
  ];
  aim(camera, [-60, 32, 32], [32, 32, 32]);
  // A wrong guess: it sees only a corner of what the camera sees.
  aim(ahead, [-20, 4, 4], [8, 4, 4]);

  it("asks for the holes of the picture where the camera is, after the picture ahead, and only one level deep", () => {
    const [wanted, known] = [
      new Array<GeometryNode>(),
      new Set<GeometryNode>(),
    ];
    const parts = {
      gpu: {
        holdPoints: () => ({ placeOf: () => null }),
        canvas: { height: 1000 },
      },
      cloud: new THREE.Object3D(),
      tree: { root },
      memory: { touch() {}, freeMemory() {}, keep() {} },
      loader: {
        enqueue: (node: GeometryNode) => wanted.push(node),
        markSeen: (node: GeometryNode) => known.add(node),
        loadQueued() {},
      },
      spacing: { radiusOf: () => 1 },
      coloured: false,
      mostBytes: 1,
    };
    const drawing = new GpuDrawing(
      parts as unknown as ConstructorParameters<typeof GpuDrawing>[0],
    );
    drawing.choose({
      camera,
      ahead,
      destination: null,
      points: 1e9,
      moving: true,
    });
    const chooser = new NodeChooser(
      { root } as unknown as NodeTree,
      new THREE.Object3D(),
    );
    const limits = {
      points: 1e9,
      leastSpacing: 0.6,
      half: 500,
      faithfulness: 1.2,
    };
    const [onlyAhead, now] = [
      new Array<GeometryNode>(),
      new Set<GeometryNode>(),
    ];
    chooser.choose(
      ahead,
      limits,
      () => false,
      (node) => {
        if (!node.loaded) onlyAhead.push(node);
      },
    );
    chooser.choose(
      camera,
      limits,
      () => false,
      (node) => now.add(node),
    );
    const firstTimes = [...new Set(wanted)].filter(({ loaded }) => !loaded); // the loader takes no other
    expect(onlyAhead.length).toBeGreaterThan(0);
    expect(firstTimes.slice(0, onlyAhead.length)).toEqual(onlyAhead);
    const holes = [...now].filter(
      (node) =>
        !node.loaded && node.parent!.loaded && !onlyAhead.includes(node),
    );
    expect(holes.length).toBeGreaterThan(0);
    expect(firstTimes.slice(onlyAhead.length).map(({ name }) => name)).toEqual(
      holes.map(({ name }) => name),
    );
    const deeper = [...now].filter(
      (node) =>
        node.parent !== null &&
        !node.parent.loaded &&
        !onlyAhead.includes(node),
    );
    expect(deeper.length).toBeGreaterThan(0);
    for (const node of deeper)
      expect([wanted.includes(node), known.has(node)]).toEqual([false, true]);
  });
});

describe("GpuDrawing when the camera stops", () => {
  const { root, all } = octree(4, randoms(9), 0.6);
  // Some of the finest are not there yet: a choice at the limit may put them in place of others.
  for (const [i, node] of all.entries())
    if (node.level >= 3 && i % 3 === 0)
      (node as { loaded: boolean }).loaded = false;
  const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 1e5);
  const look = (x: number) => {
    camera.position.set(x, 32, 32);
    camera.up.set(0, 0, 1);
    camera.lookAt(32, 32, 32);
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  };
  const chooser = new NodeChooser(
    { root } as unknown as NodeTree,
    new THREE.Object3D(),
  );
  const chosen = (
    faithfulness: number,
    points: number,
    isShown: (node: GeometryNode) => boolean,
  ) =>
    new Set(
      chooser.choose(
        camera,
        { points, leastSpacing: 0.6, half: 500, faithfulness },
        isShown,
        () => {},
      ).nodes,
    );

  /** Moving closer to `x`, then at `x`, then at rest there. */
  const stop = (x: number, points: number) => {
    const counts = { touched: 0, wanted: new Set<GeometryNode>() };
    const parts = {
      gpu: {
        holdPoints: () => ({ placeOf: () => null }),
        canvas: { height: 1000 },
      },
      cloud: new THREE.Object3D(),
      tree: { root },
      memory: { touch: () => counts.touched++, freeMemory() {}, keep() {} },
      loader: {
        enqueue: (node: GeometryNode) => counts.wanted.add(node),
        markSeen() {},
        loadQueued() {},
      },
      spacing: { radiusOf: () => 1 },
      coloured: false,
      mostBytes: 1,
    };
    const drawing = new GpuDrawing(
      parts as unknown as ConstructorParameters<typeof GpuDrawing>[0],
    );
    const view = (moving: boolean) => ({
      camera,
      ahead: null,
      destination: null,
      points,
      moving,
    });
    look(x + 0.05 * (32 - x));
    drawing.choose(view(true));
    look(x);
    drawing.choose(view(true));
    const moving = {
      drawn: new Set(
        drawing.drawn as readonly unknown[] as readonly GeometryNode[],
      ),
      wanted: new Set(counts.wanted),
    };
    [counts.touched, counts.wanted] = [0, new Set()];
    drawing.choose(view(false));
    return {
      moving,
      still: {
        drawn: new Set(
          drawing.drawn as readonly unknown[] as readonly GeometryNode[],
        ),
        wanted: counts.wanted,
        touched: counts.touched,
      },
    };
  };

  it("keeps what was drawn while moving, asks for nothing new, and keeps the place", () => {
    let [band, scenes] = [0, 0];
    for (let x = -40; x >= -1500; x *= 1.15) {
      look(x);
      const unbounded = [...chosen(1, 1e9, () => false)].reduce(
        (sum, node) => sum + node.numPoints,
        0,
      );
      for (const points of [1e9, Math.floor(unbounded * 0.9)]) {
        const { moving, still } = stop(x, points);
        const names = (nodes: ReadonlySet<GeometryNode>) =>
          [...nodes].map(({ name }) => name).sort();
        expect(names(still.drawn)).toEqual(names(moving.drawn));
        expect(
          [...still.wanted].filter(
            (node) => !node.loaded && !moving.wanted.has(node),
          ),
        ).toEqual([]);
        expect(still.touched).toBe(still.drawn.size);
        // Where a choice without the bonus for what is drawn differs, keeping the place is not for free: enough such scenes make the test worth something.
        const isShown = (node: GeometryNode) => moving.drawn.has(node);
        const [kept, dropped] = [
          chosen(1.2, points, isShown),
          chosen(1, points, isShown),
        ];
        if ([...kept].some((node) => !dropped.has(node))) band++;
        scenes++;
      }
    }
    expect(band).toBeGreaterThan(scenes / 10);
  });
});

describe("GpuDrawing as it chooses again", () => {
  afterEach(() => vi.restoreAllMocks());

  type Choose = NodeChooser["choose"];
  /** One level of eight nodes below the root, all loaded; `loadQueued` and `freeMemory` are counted. `chosen` can script what the chooser returns. */
  function fixture(levels = 1) {
    const { root, all } = octree(levels, randoms(2), 1);
    const calls = { loadQueued: 0, freeMemory: 0, touched: 0, kept: 0 };
    const asked = {
      placeOf: 0,
      radiusOf: 0,
      enqueued: new Set<GeometryNode>(),
    };
    const choose = NodeChooser.prototype.choose;
    const chosen = vi
      .spyOn(NodeChooser.prototype, "choose")
      .mockImplementation(function (
        this: NodeChooser,
        ...args: Parameters<Choose>
      ) {
        return choose.apply(this, args);
      });
    const holder = {
      placeOf: () => (asked.placeOf++, null),
      add: vi.fn((_node: unknown, _loaded: unknown) => true),
      remove: vi.fn(),
      bytesOf: (points: number) => points * 12,
      destroy: vi.fn(),
    };
    const added: unknown[][] = [];
    const cloud = new THREE.Object3D();
    const gpu = {
      holdPoints: () => holder,
      canvas: { height: 1000 },
    };
    const parts = {
      gpu,
      cloud,
      tree: { root },
      memory: {
        touch: () => calls.touched++,
        freeMemory: () => calls.freeMemory++,
        keep: () => calls.kept++,
      },
      loader: {
        enqueue: (node: GeometryNode) => asked.enqueued.add(node),
        markSeen() {},
        loadQueued: () => calls.loadQueued++,
      },
      spacing: {
        radiusOf: () => (asked.radiusOf++, 1),
        add: (...args: unknown[]) => added.push(args),
      },
      coloured: false,
      mostBytes: 1,
    };
    const drawing = new GpuDrawing(
      parts as unknown as ConstructorParameters<typeof GpuDrawing>[0],
    );
    const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 1e5);
    camera.position.set(-100, 32, 32);
    camera.up.set(0, 0, 1);
    camera.lookAt(32, 32, 32);
    camera.updateMatrixWorld();
    const view = (more: Partial<Parameters<GpuDrawing["choose"]>[0]> = {}) => ({
      camera,
      ahead: null,
      destination: null,
      points: 1e9,
      moving: true,
      ...more,
    });
    return {
      drawing,
      root,
      all,
      calls,
      asked,
      holder,
      added,
      cloud,
      chosen,
      camera,
      gpu,
      view,
    };
  }

  it("chooses once for a view that does not change", () => {
    const { drawing, calls, view } = fixture();
    drawing.choose(view());
    drawing.choose(view());
    expect(calls).toEqual({
      loadQueued: 1,
      freeMemory: 1,
      touched: 9,
      kept: 0,
    });
  });

  it("chooses again for the same view after the nodes have changed", () => {
    const { drawing, calls, view } = fixture();
    drawing.choose(view());
    drawing.changed();
    drawing.choose(view());
    expect(calls.loadQueued).toBe(2);
  });

  it("chooses once more, not twice, after the nodes have changed", () => {
    const { drawing, calls, view } = fixture();
    drawing.choose(view());
    drawing.changed();
    drawing.choose(view());
    drawing.choose(view());
    expect(calls.loadQueued).toBe(2);
  });

  it.each([
    {
      change: "the camera moves",
      apply: ({ camera }: ReturnType<typeof fixture>) => {
        camera.position.x = -101;
        camera.updateMatrixWorld();
      },
    },
    {
      change: "its field of view changes",
      apply: ({ camera }: ReturnType<typeof fixture>) => {
        camera.fov = 40;
        camera.updateProjectionMatrix();
      },
    },
    {
      change: "its near plane changes",
      apply: ({ camera }: ReturnType<typeof fixture>) => {
        camera.near = 0.2;
        camera.updateProjectionMatrix();
      },
    },
    {
      change: "the canvas becomes higher",
      apply: ({ gpu }: ReturnType<typeof fixture>) => {
        gpu.canvas.height = 1001;
      },
    },
  ])("chooses again when $change", ({ apply }) => {
    const f = fixture();
    f.drawing.choose(f.view());
    apply(f);
    f.drawing.choose(f.view());
    expect(f.calls.loadQueued).toBe(2);
  });

  it.each([
    { change: "the points allowed change", more: { points: 5e8 } },
    { change: "the camera stops", more: { moving: false } },
    {
      change: "the camera flies somewhere",
      more: { destination: new THREE.PerspectiveCamera() },
    },
    {
      change: "the camera looks ahead",
      more: { ahead: new THREE.PerspectiveCamera() },
    },
  ])("chooses again when $change", ({ more }) => {
    const { drawing, calls, view } = fixture();
    drawing.choose(view());
    drawing.choose(view(more as never));
    expect(calls.loadQueued).toBe(2);
  });

  it.each([
    {
      changes: "the camera moves and its field of view changes",
      apply: ({ camera }: ReturnType<typeof fixture>) => {
        camera.position.x = -101;
        camera.updateMatrixWorld();
        camera.fov = 40;
        camera.updateProjectionMatrix();
      },
      more: {},
    },
    {
      changes: "the camera moves and the points allowed change",
      apply: ({ camera }: ReturnType<typeof fixture>) => {
        camera.position.x = -101;
        camera.updateMatrixWorld();
      },
      more: { points: 5e8 },
    },
    {
      changes: "the camera moves and looks ahead",
      apply: ({ camera }: ReturnType<typeof fixture>) => {
        camera.position.x = -101;
        camera.updateMatrixWorld();
      },
      more: { ahead: new THREE.PerspectiveCamera() },
    },
    {
      changes: "the points allowed change and the camera stops",
      apply: () => {},
      more: { points: 5e8, moving: false },
    },
    {
      changes: "the points allowed change and the canvas becomes higher",
      apply: ({ gpu }: ReturnType<typeof fixture>) => {
        gpu.canvas.height = 1001;
      },
      more: { points: 5e8 },
    },
    {
      changes: "the points allowed change and the camera flies somewhere",
      apply: () => {},
      more: { points: 5e8, destination: new THREE.PerspectiveCamera() },
    },
  ])("chooses again when $changes at once", ({ apply, more }) => {
    const f = fixture();
    f.drawing.choose(f.view());
    apply(f);
    f.drawing.choose(f.view(more as never));
    expect(f.calls.loadQueued).toBe(2);
  });

  it("chooses again when the camera turns while its field of view changes", () => {
    const f = fixture();
    f.drawing.choose(f.view());
    f.camera.lookAt(32, 40, 32);
    f.camera.updateMatrixWorld();
    f.camera.fov = 40;
    f.camera.updateProjectionMatrix();
    f.drawing.choose(f.view());
    expect(f.calls.loadQueued).toBe(2);
  });

  it("asks the loader for each node that is chosen, the one that is not loaded among them", () => {
    const { drawing, root, asked, view } = fixture();
    (root.children[3] as { loaded: boolean }).loaded = false;
    drawing.choose(view());
    expect([...asked.enqueued].map(({ name }) => name).sort()).toEqual([
      "r",
      "r0",
      "r1",
      "r2",
      "r3",
      "r4",
      "r5",
      "r6",
      "r7",
    ]);
  });

  it("asks the points and the spacing for each node that it lists", () => {
    const { drawing, asked, view } = fixture();
    drawing.choose(view());
    drawing.tableFor(1e9);
    expect([asked.placeOf, asked.radiusOf]).toEqual([9, 9]);
  });

  it("keeps in memory the loaded nodes that the camera it looks ahead from sees", () => {
    const { drawing, calls, camera, view } = fixture();
    drawing.choose(view({ ahead: camera.clone() }));
    expect(calls.kept).toBe(9);
  });

  it("makes room in memory each time that it chooses", () => {
    const { drawing, calls, view } = fixture();
    drawing.choose(view());
    drawing.changed();
    drawing.choose(view());
    expect(calls.freeMemory).toBe(2);
  });

  it("draws the nodes that are left, and touches them again, when one that was drawn is no longer loaded", () => {
    const { drawing, root, calls, view } = fixture();
    drawing.choose(view());
    (root.children[3] as { loaded: boolean }).loaded = false;
    drawing.changed();
    drawing.choose(view());
    expect([drawing.drawn.length, calls.touched]).toEqual([8, 17]);
  });

  it("draws the node that has arrived, and touches them again, when it comes after the others", () => {
    const { drawing, root, calls, view } = fixture();
    (root.children[3] as { loaded: boolean }).loaded = false;
    drawing.choose(view());
    (root.children[3] as { loaded: boolean }).loaded = true;
    drawing.changed();
    drawing.choose(view());
    expect([drawing.drawn.length, calls.touched]).toEqual([9, 17]);
  });

  it("chooses again when the camera moves along x and its shape changes in the same frame", () => {
    const { drawing, calls, camera, view } = fixture();
    drawing.choose(view());
    camera.position.x += 1;
    camera.updateMatrixWorld();
    camera.aspect = 2;
    camera.updateProjectionMatrix();
    drawing.choose(view());
    expect(calls.loadQueued).toBe(2);
  });

  it("draws the root when the view allows fewer points than it has", () => {
    const { drawing, view } = fixture();
    drawing.choose(view({ points: 10 }));
    expect(drawing.drawn.map(({ name }) => name)).toEqual(["r"]);
  });

  it("draws only the first level below the root on a canvas 100 pixels high", () => {
    const { drawing, gpu, view } = fixture(2);
    gpu.canvas.height = 100;
    drawing.choose(view());
    expect(drawing.drawn).toHaveLength(9);
  });

  it("draws the nodes that are loaded, with a parent that is drawn", () => {
    const { drawing, root, view } = fixture();
    (root.children[3] as { loaded: boolean }).loaded = false;
    drawing.choose(view());
    expect(drawing.drawn.map(({ name }) => name).sort()).toEqual(
      ["r", "r0", "r1", "r2", "r4", "r5", "r6", "r7"].sort(),
    );
  });

  it("draws nothing below a root that is not loaded", () => {
    const { drawing, root, view } = fixture();
    (root as { loaded: boolean }).loaded = false;
    drawing.choose(view());
    expect(drawing.drawn).toEqual([]);
  });

  it("touches what it draws once while moving, until the nodes drawn are others", () => {
    const { drawing, calls, view } = fixture();
    drawing.choose(view());
    drawing.choose(view({ points: 5e8 }));
    expect(calls.touched).toBe(9);
  });

  it("touches what it draws again each time that the camera is at rest", () => {
    const { drawing, calls, view } = fixture();
    drawing.choose(view());
    drawing.choose(view({ moving: false }));
    expect(calls.touched).toBe(18);
  });

  describe("with a flight to a destination", () => {
    const flight = () => new THREE.PerspectiveCamera(30, 1.5, 0.1, 1e5);
    it("keeps the nodes of a destination somewhere else when the flight turns to it", () => {
      const { drawing, calls, camera, view } = fixture();
      drawing.choose(view({ destination: flight() }));
      drawing.choose(view({ destination: camera.clone(), points: 5e8 }));
      // The one node seen from the origin, then the nine that the camera sees.
      expect(calls.kept).toBe(10);
    });

    it("keeps the nodes of a destination again for a flight to the same place after the one before it ended", () => {
      const { drawing, calls, view } = fixture();
      const destination = flight();
      drawing.choose(view({ destination }));
      drawing.choose(view({ points: 5e8 }));
      drawing.choose(view({ destination, points: 4e8 }));
      expect(calls.kept).toBe(2);
    });

    it("keeps in memory the one loaded node that a destination at the origin sees", () => {
      const { drawing, root, calls, view } = fixture();
      (root.children[3] as { loaded: boolean }).loaded = false;
      drawing.choose(view({ destination: flight() }));
      expect(calls.kept).toBe(1);
    });
  });

  describe("when the nodes that are chosen follow one another", () => {
    /** Chooses what each round says, each of nodes `names` of the tree: the root is r, its children r0 to r7. */
    const rounds = (...lists: string[][]) => {
      const f = fixture();
      const byName = new Map(
        [f.root, ...f.root.children].map((node) => [node!.name, node!]),
      );
      const queue = lists.map((names) =>
        names.map((name) => byName.get(name)!),
      );
      f.chosen.mockImplementation(() => ({
        nodes: queue.shift()!,
        points: 0,
        full: false,
      }));
      const next = () => {
        f.drawing.changed();
        f.drawing.choose(f.view());
        return f.drawing.drawn.map(({ name }) => name);
      };
      return { ...f, next };
    };

    it("draws them in the order of the last choice when they are the same, in another order", () => {
      const { next } = rounds(["r", "r0", "r1"], ["r", "r1", "r0"]);
      next();
      expect(next()).toEqual(["r", "r1", "r0"]);
    });

    it("touches nothing again when they are the same, in another order, while moving", () => {
      const { next, calls } = rounds(["r", "r0", "r1"], ["r", "r1", "r0"]);
      next();
      next();
      expect(calls.touched).toBe(3);
    });

    it("lists them again when the table has only the first of them, and they come in another order", () => {
      const { next, drawing } = rounds(["r", "r0", "r1"], ["r", "r1", "r0"]);
      next();
      drawing.tableFor(2000);
      next();
      expect(drawing.tableFor(2000)!.nodes.map(({ name }) => name)).toEqual([
        "r",
        "r1",
      ]);
    });

    it("lists them once when they are the same, in the same order, and the table has only the first of them", () => {
      const { next, drawing } = rounds(["r", "r0", "r1"], ["r", "r0", "r1"]);
      next();
      drawing.tableFor(2000);
      next();
      expect(drawing.tableFor(2000)!.version).toBe(1);
    });

    it("lists them once when they are the same, in another order, and the table has all of them", () => {
      const { next, drawing } = rounds(["r", "r0", "r1"], ["r", "r1", "r0"]);
      next();
      drawing.tableFor(1e9);
      next();
      expect(drawing.tableFor(1e9)!.version).toBe(1);
    });

    it("lists them again when they are as many, and are other nodes", () => {
      const { next, drawing } = rounds(["r", "r0"], ["r", "r1"]);
      next();
      drawing.tableFor(1e9);
      next();
      expect(drawing.tableFor(1e9)!.nodes.map(({ name }) => name)).toEqual([
        "r",
        "r1",
      ]);
    });

    it("draws the other nodes, and touches them, when they are as many", () => {
      const { next, calls } = rounds(["r", "r0"], ["r", "r1"]);
      next();
      expect([next(), calls.touched]).toEqual([["r", "r1"], 4]);
    });
  });

  describe("with a flight, when the nodes that are chosen are scripted", () => {
    const flying = () => {
      const f = fixture();
      const [near, far] = [f.root.children[0]!, f.root.children[3]!];
      (far as { loaded: boolean }).loaded = false;
      const queue = [[near, far], [], []];
      f.chosen.mockImplementation(() => ({
        nodes: queue.shift()!,
        points: 0,
        full: false,
      }));
      const destination = new THREE.PerspectiveCamera();
      return { ...f, near, far, destination };
    };

    it("asks again for the nodes of the destination in each frame of the flight", () => {
      const { drawing, asked, near, far, view, destination } = flying();
      drawing.choose(view({ destination }));
      asked.enqueued.clear();
      drawing.choose(view({ destination, points: 5e8 }));
      expect([...asked.enqueued]).toEqual([near, far]);
    });

    it("keeps in memory, in each frame of the flight, only those of its nodes that are loaded", () => {
      const { drawing, calls, view, destination } = flying();
      drawing.choose(view({ destination }));
      expect(calls.kept).toBe(1);
    });
  });

  describe("when the points of a node arrive", () => {
    const arriving = () => {
      const f = fixture();
      f.cloud.position.set(100, 200, 300);
      const node = {
        name: "r3",
        loaded: false,
        numPoints: 0,
        oneTimeDisposeHandlers: [] as (() => void)[],
        boundingBox: new THREE.Box3(
          new THREE.Vector3(1, 2, 3),
          new THREE.Vector3(5, 6, 7),
        ),
      } as unknown as GeometryNode & {
        oneTimeDisposeHandlers: (() => void)[];
        sceneNode?: { geometry: unknown; matrixWorld: THREE.Matrix4 };
      };
      const loaded = {
        pieces: [],
        points: 2000,
        frame: { start: [0, 0, 0], step: [1, 1, 1] },
      } as unknown as Parameters<GpuDrawing["add"]>[1];
      return { ...f, node, loaded };
    };

    it("is refused, and leaves the node as it was, when the GPU has no room", () => {
      const { drawing, holder, node, loaded } = arriving();
      holder.add.mockReturnValueOnce(false);
      expect([
        drawing.add(node, loaded),
        node.loaded,
        node.numPoints,
        node.oneTimeDisposeHandlers.length,
      ]).toEqual([null, false, 0, 0]);
    });

    it("gives the points to the GPU, and the pieces to the spacing", () => {
      const { drawing, holder, added, node, loaded } = arriving();
      drawing.add(node, loaded);
      expect([holder.add.mock.calls, added]).toEqual([
        [[node, loaded]],
        [[node, loaded.pieces]],
      ]);
    });

    it("marks the node as loaded, with its points", () => {
      const { drawing, node, loaded } = arriving();
      drawing.add(node, loaded);
      expect([node.loaded, node.numPoints]).toEqual([true, 2000]);
    });

    it("places the sample of the node at its corner in the scene, which is moved by the cloud", () => {
      const { drawing, node, loaded } = arriving();
      drawing.add(node, loaded);
      expect([
        node.sceneNode!.geometry === node.geometry,
        new THREE.Vector3()
          .setFromMatrixPosition(node.sceneNode!.matrixWorld)
          .toArray(),
      ]).toEqual([true, [101, 202, 303]]);
    });

    it("keeps the intensity in the sample of the root only", () => {
      const { drawing, node, loaded, root } = arriving();
      const first = root as unknown as typeof node;
      first.oneTimeDisposeHandlers = [];
      drawing.add(node, loaded);
      drawing.add(first, loaded);
      expect([
        Object.keys(node.geometry!.attributes),
        Object.keys(first.geometry!.attributes),
      ]).toEqual([["position"], ["position", "intensity"]]);
    });

    it("tells the bytes of the sample and of the points on the GPU", () => {
      const { drawing, node, loaded } = arriving();
      const bytes = drawing.add(node, loaded)!;
      // 18,000 bytes of sample and 2,000 points of 12 bytes.
      expect(bytes).toBe(42_000);
    });

    it("chooses again for a view that did not change", () => {
      const { drawing, node, loaded, calls, view } = arriving();
      drawing.choose(view());
      drawing.add(node, loaded);
      drawing.choose(view());
      expect(calls.loadQueued).toBe(2);
    });

    it("gives the points back, and the sample, when the node is disposed of", () => {
      const { drawing, holder, node, loaded } = arriving();
      drawing.add(node, loaded);
      for (const dispose of node.oneTimeDisposeHandlers) dispose();
      expect([holder.remove.mock.calls, node.sceneNode]).toEqual([
        [[node]],
        undefined,
      ]);
    });

    it("gives the GPU's points up when it is closed", () => {
      const { drawing, holder } = arriving();
      drawing.close();
      expect(holder.destroy).toHaveBeenCalledTimes(1);
    });
  });

  describe("what it lists for the GPU", () => {
    it("is nothing when nothing is drawn", () => {
      const { drawing } = fixture();
      expect(drawing.tableFor(1e9)).toBeNull();
    });

    it.each([
      { most: 1e9, nodes: 9 },
      { most: 5000, nodes: 5 },
      { most: 4999, nodes: 4 },
      { most: 1, nodes: 1 },
    ])(
      "is the $nodes first nodes, among nine of a thousand points, when the most is $most",
      ({ most, nodes }) => {
        const { drawing, view } = fixture();
        drawing.choose(view());
        expect(drawing.tableFor(most)!.nodes.length).toBe(nodes);
      },
    );

    it("is made once for the same most and the same nodes", () => {
      const { drawing, view } = fixture();
      drawing.choose(view());
      drawing.tableFor(5000);
      expect(drawing.tableFor(5000)!.version).toBe(1);
    });

    it("is made again for a most that holds other nodes", () => {
      const { drawing, view } = fixture();
      drawing.choose(view());
      drawing.tableFor(5000);
      expect(drawing.tableFor(6000)!.version).toBe(2);
    });
  });
});
