import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HierarchyPiece } from "../src/viewer/nodes/hierarchyPiece.js";
import { NodeLoader } from "../src/viewer/nodes/nodeLoader.js";
import type { NodePoints } from "../src/viewer/nodes/nodePoints.js";
import { NodeTree, type GeometryNode } from "../src/viewer/nodes/nodeTree.js";
import { WrongContent } from "../src/net/range.js";
import {
  UnreadableOctree,
  type OctreeFiles,
} from "../src/viewer/octreeFiles.js";

type Row = readonly [
  type: number,
  mask: number,
  points: number,
  offset: bigint,
  size: bigint,
];

function piece(rows: readonly Row[]): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(rows.length * 22));
  rows.forEach(([type, mask, points, offset, size], i) => {
    view.setUint8(i * 22, type);
    view.setUint8(i * 22 + 1, mask);
    view.setUint32(i * 22 + 2, points, true);
    view.setBigInt64(i * 22 + 6, offset, true);
    view.setBigInt64(i * 22 + 14, size, true);
  });
  return view.buffer;
}

describe("NodeLoader", () => {
  afterEach(() => vi.useRealTimers());

  /** What is in them is not the loader's business. */
  const pointsFrom = (
    read: OctreeFiles["read"],
  ): Pick<NodePoints, "bring"> => ({
    bring: async (_, { place }, signal, hasCome) => {
      await read("octree.bin", place, signal);
      signal.throwIfAborted();
      hasCome();
      return { pieces: [], points: 1, frame: {} as never };
    },
  });
  const place = { offset: 0n, size: 8n };
  const build = (
    read: OctreeFiles["read"],
    placeOf: (i: number) => typeof place = () => place,
    options: {
      onChange?: (() => void) | undefined;
      bring?: Pick<NodePoints, "bring">["bring"];
    } = {},
  ) => {
    const nodes = Array.from(
      { length: 20 },
      (_, i) =>
        ({
          name: `r${i}`,
          parent: null,
          loaded: false,
        }) as unknown as GeometryNode,
    );
    const tree = {
      holds: () => true,
      isOpen: () => true,
      continues: () => false,
      recordOf: (node: GeometryNode) => ({
        continues: false,
        points: 1,
        place: placeOf(nodes.indexOf(node)),
        children: [],
      }),
    } as unknown as NodeTree;
    const onLost = vi.fn();
    const loader = new NodeLoader(
      {
        files: { read, metadata: () => Promise.reject(new Error()) },
        tree,
        most: 4,
        points: options.bring ? { bring: options.bring } : pointsFrom(read),
      },
      { onChange: options.onChange ?? (() => {}), onLost },
    );
    const look = (from: number) => {
      nodes.slice(from).forEach((node) => loader.enqueue(node));
      loader.loadQueued();
    };
    const lookAt = (...indices: number[]) => {
      for (const i of indices) loader.enqueue(nodes[i]!);
      loader.loadQueued();
    };
    return { loader, look, lookAt, onLost };
  };

  it("asks for a few at a time, and gives up those that the view has left for others, not in the frame they leave", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const { look, loader } = build((_, __, signal) => {
      signals.push(signal);
      return new Promise(() => {});
    });
    look(0);
    look(0);
    expect(signals.length).toBe(4);
    // Many more are ready than there are places, and those that have just left may be at the edge of the picture.
    look(2);
    expect(signals.map(({ aborted }) => aborted)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    await vi.advanceTimersByTimeAsync(250);
    look(2);
    expect(signals.map(({ aborted }) => aborted)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
    loader.close();
  });

  it("until the first node is handed over, lets only a few that cannot be drawn yet share the line with it", async () => {
    const root = {
      name: "r",
      parent: null,
      loaded: false,
    } as unknown as GeometryNode;
    const children = Array.from(
      { length: 10 },
      (_, i) =>
        ({
          name: `r${i}`,
          parent: root,
          loaded: false,
        }) as unknown as GeometryNode,
    );
    const tree = {
      holds: () => true,
      isOpen: () => true,
      continues: () => false,
      recordOf: () => ({ continues: false, points: 1, place, children: [] }),
    } as unknown as NodeTree;
    const answers: (() => void)[] = [];
    const read: OctreeFiles["read"] = () =>
      new Promise((answer) => answers.push(() => answer(new ArrayBuffer(8))));
    const loader = new NodeLoader(
      {
        files: { read, metadata: () => Promise.reject(new Error()) },
        tree,
        most: 20,
        points: pointsFrom(read),
      },
      { onChange: () => {}, onLost: () => {} },
    );
    const look = () => {
      [root, ...children].forEach((node) => loader.enqueue(node));
      loader.loadQueued();
    };
    look();
    look();
    expect(answers.length).toBe(1 + 6);
    answers[0]!();
    await new Promise((resolve) => setTimeout(resolve));
    expect(loader.takeArrived()?.node).toBe(root);
    (root as { loaded: boolean }).loaded = true;
    look();
    expect(answers.length).toBe(1 + 10);
    loader.close();
  });

  it("gives up only as many as the new ones need, those that the view left first, and keeps one at the edge that comes back", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const { lookAt, loader } = build((_, __, signal) => {
      signals.push(signal);
      return new Promise(() => {});
    });
    lookAt(0, 1, 2, 3);
    await vi.advanceTimersByTimeAsync(16);
    lookAt(0, 2, 3); // the first to leave
    await vi.advanceTimersByTimeAsync(300);
    // The node at the edge leaves for a frame, and four new nodes want two places: more are ready than have left.
    lookAt(2, 3, 4, 5, 6, 7);
    expect(signals.map(({ aborted }) => aborted)).toEqual([
      false,
      true,
      false,
      false,
      false,
    ]);
    await vi.advanceTimersByTimeAsync(16);
    lookAt(0, 2, 3, 4);
    expect(signals.length).toBe(5);
    loader.close();
  });

  it("asks a server that fails less and less, and not in every frame", async () => {
    vi.useFakeTimers();
    let asked = 0;
    const { loader, look } = build(() => {
      asked++;
      return Promise.reject(new Error("503"));
    });
    for (let frame = 0; frame < 60 * 60; frame++) {
      look(0);
      await vi.advanceTimersByTimeAsync(1000 / 60);
    }
    expect(loader.inTrouble).toBe(true);
    expect(asked).toBeGreaterThan(8);
    expect(asked).toBeLessThan(60);
    loader.close();
  });

  it("asks again for a damaged node only after a while, and goes on with the others", async () => {
    vi.useFakeTimers();
    let damaged = 0;
    let others = 0;
    const { look, loader } = build(
      (_, { offset }) => {
        if (offset === 7n)
          return Promise.reject(new Error(`Damaged, ${++damaged} times.`));
        others++;
        return Promise.resolve(new ArrayBuffer(8));
      },
      (i) => ({ offset: BigInt(i), size: 8n }),
    );
    for (let frame = 0; frame < 120; frame++) {
      look(0);
      while (loader.takeArrived());
      await vi.advanceTimersByTimeAsync(1000 / 60);
    }
    expect(damaged).toBeLessThan(5);
    expect(others).toBeGreaterThan(100);
    expect(loader.inTrouble).toBe(false);
    loader.close();
  });

  describe("with one node after the other", () => {
    const flush = () => vi.advanceTimersByTimeAsync(0);
    /** Every node asks for 8 bytes, and the one at offset 7 fails. */
    const damagedSeventh = (onChange?: () => void) =>
      build(
        (_, { offset }) =>
          offset === 7n
            ? Promise.reject(new Error("Damaged."))
            : Promise.resolve(new ArrayBuffer(8)),
        (i) => ({ offset: BigInt(i), size: 8n }),
        { onChange },
      );

    it("is not loading before it is asked", () => {
      const { loader } = build(() => new Promise(() => {}));
      expect(loader.loading).toBe(false);
      loader.close();
    });

    it("is loading while a node is on its way", () => {
      const { loader, lookAt } = build(() => new Promise(() => {}));
      lookAt(0);
      expect(loader.loading).toBe(true);
      loader.close();
    });

    it("is in trouble once three answers in a row have failed", async () => {
      vi.useFakeTimers();
      const { loader, lookAt } = build(() => Promise.reject(new Error("503")));
      lookAt(0, 1, 2);
      await flush();
      expect(loader.inTrouble).toBe(true);
      loader.close();
    });

    it("is not in trouble after two answers in a row have failed", async () => {
      vi.useFakeTimers();
      const { loader, lookAt } = build(() => Promise.reject(new Error("503")));
      lookAt(0, 1);
      await flush();
      expect(loader.inTrouble).toBe(false);
      loader.close();
    });

    it("is not in trouble when the nodes fail after their bytes have come", async () => {
      vi.useFakeTimers();
      const { loader, lookAt } = build(
        () => Promise.resolve(new ArrayBuffer(8)),
        undefined,
        {
          bring: async (_, __, ___, hasCome) => {
            hasCome();
            throw new Error("Decoder gone.");
          },
        },
      );
      lookAt(0, 1, 2, 3);
      await flush();
      expect(loader.inTrouble).toBe(false);
      loader.close();
    });

    it("says that nodes of the view are lacking after the third time that one has failed, and no longer when it is not wanted", async () => {
      vi.useFakeTimers();
      const { loader, lookAt } = damagedSeventh();
      lookAt(7);
      await flush();
      await vi.advanceTimersByTimeAsync(600);
      lookAt(7);
      await flush();
      await vi.advanceTimersByTimeAsync(1100);
      lookAt(7);
      await flush();
      expect(loader.isLacking).toBe(false);
      lookAt(7);
      expect(loader.isLacking).toBe(true);
      lookAt(8);
      expect(loader.isLacking).toBe(false);
      loader.close();
    });

    it("asks to be called again just after the pause of a node that failed has ended, not before", async () => {
      vi.useFakeTimers();
      const onChange = vi.fn();
      const { loader, lookAt } = damagedSeventh(onChange);
      await vi.advanceTimersByTimeAsync(100);
      lookAt(7);
      await flush();
      lookAt(7);
      const before = onChange.mock.calls.length;
      await vi.advanceTimersByTimeAsync(500);
      expect(onChange.mock.calls.length).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(onChange.mock.calls.length).toBe(before + 1);
      loader.close();
    });

    it("asks to be called again once when the pause ends, however often it was asked during it", async () => {
      vi.useFakeTimers();
      const onChange = vi.fn();
      const { loader, lookAt } = damagedSeventh(onChange);
      lookAt(7);
      await flush();
      lookAt(7);
      lookAt(7);
      lookAt(7);
      const before = onChange.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1000);
      expect(onChange.mock.calls.length - before).toBe(1);
      loader.close();
    });

    it("sets no timer once it is closed", async () => {
      vi.useFakeTimers();
      const { loader, lookAt } = damagedSeventh();
      lookAt(7);
      await flush();
      loader.close();
      expect(vi.getTimerCount()).toBe(0);
      lookAt(7);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("has no timer left after it is closed during a pause", async () => {
      vi.useFakeTimers();
      const { loader, lookAt } = damagedSeventh();
      lookAt(7);
      await flush();
      lookAt(7);
      loader.close();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("gives up first the node that the view left first, when only one place is needed", async () => {
      vi.useFakeTimers();
      const signals: AbortSignal[] = [];
      const { lookAt, loader } = build((_, __, signal) => {
        signals.push(signal);
        return new Promise(() => {});
      });
      lookAt(0, 1, 2, 3);
      await vi.advanceTimersByTimeAsync(16);
      lookAt(1, 2, 3);
      await vi.advanceTimersByTimeAsync(16);
      lookAt(2, 3);
      await vi.advanceTimersByTimeAsync(300);
      lookAt(2, 3, 4);
      expect(signals.map(({ aborted }) => aborted)).toEqual([
        true,
        false,
        false,
        false,
        false,
      ]);
      loader.close();
    });

    it("does not ask for more nodes than it has places for, counting those that have arrived", async () => {
      const asked: number[] = [];
      const { lookAt, loader } = build(() => {
        asked.push(asked.length);
        return Promise.resolve(new ArrayBuffer(8));
      });
      lookAt(0, 1, 2, 3);
      await new Promise((resolve) => setTimeout(resolve));
      lookAt(0, 1, 2, 3, 4, 5, 6, 7);
      expect(asked.length).toBe(4);
      loader.close();
    });

    it("keeps a node that the view has just left", async () => {
      vi.useFakeTimers();
      const signals: AbortSignal[] = [];
      const { lookAt, loader } = build((_, __, signal) => {
        signals.push(signal);
        return new Promise(() => {});
      });
      lookAt(0);
      lookAt();
      await vi.advanceTimersByTimeAsync(100);
      loader.giveUpLeft();
      expect(signals.map(({ aborted }) => aborted)).toEqual([false]);
      loader.close();
    });

    it("does not ask again for a while after three answers in a row have failed", async () => {
      vi.useFakeTimers();
      let asked = 0;
      const { loader, lookAt } = build(() => {
        asked++;
        return Promise.reject(new Error("503"));
      });
      lookAt(0, 1, 2, 3);
      await flush();
      lookAt(4);
      expect(asked).toBe(4);
      await vi.advanceTimersByTimeAsync(2001);
      lookAt(4);
      expect(asked).toBe(5);
      loader.close();
    });

    it("gives up only as many as the new ones need when places are free for some", async () => {
      vi.useFakeTimers();
      const signals: AbortSignal[] = [];
      const { lookAt, loader } = build((_, __, signal) => {
        signals.push(signal);
        return new Promise(() => {});
      });
      lookAt(0, 1, 2);
      await vi.advanceTimersByTimeAsync(16);
      lookAt(2);
      await vi.advanceTimersByTimeAsync(300);
      lookAt(2, 3, 4);
      expect(signals.map(({ aborted }) => aborted)).toEqual([
        true,
        false,
        false,
        false,
        false,
      ]);
      loader.close();
    });

    it("keeps a node that the view still wants, however long it takes", async () => {
      vi.useFakeTimers();
      const signals: AbortSignal[] = [];
      const { lookAt, loader } = build((_, __, signal) => {
        signals.push(signal);
        return new Promise(() => {});
      });
      lookAt(0);
      await vi.advanceTimersByTimeAsync(2000);
      lookAt(0);
      loader.giveUpLeft();
      expect(signals.map(({ aborted }) => aborted)).toEqual([false]);
      loader.close();
    });

    it("gives up a node whose bytes have not come when the view has left it for 700 ms", async () => {
      vi.useFakeTimers();
      const signals: AbortSignal[] = [];
      const { lookAt, loader } = build((_, __, signal) => {
        signals.push(signal);
        return new Promise(() => {});
      });
      lookAt(0);
      lookAt();
      await vi.advanceTimersByTimeAsync(700);
      loader.giveUpLeft();
      expect([signals[0]!.aborted, loader.loading]).toEqual([true, false]);
      loader.close();
    });

    it("keeps a node whose bytes have come when the view has left it for a long time", async () => {
      vi.useFakeTimers();
      const signals: AbortSignal[] = [];
      const { lookAt, loader } = build(
        () => Promise.resolve(new ArrayBuffer(8)),
        undefined,
        {
          bring: (_, __, signal, hasCome) => {
            signals.push(signal);
            hasCome();
            return new Promise(() => {});
          },
        },
      );
      lookAt(0);
      lookAt();
      await vi.advanceTimersByTimeAsync(2000);
      loader.giveUpLeft();
      expect(signals.map(({ aborted }) => aborted)).toEqual([false]);
      loader.close();
    });

    /** A loader whose nodes take `durations` milliseconds, one after the other. */
    const timed = (...durations: number[]) =>
      build(
        () =>
          new Promise((answer) =>
            setTimeout(() => answer(new ArrayBuffer(8)), durations.shift()),
          ),
      );

    it("takes the time of the first node as the delay", async () => {
      vi.useFakeTimers();
      const { loader, lookAt } = timed(100);
      lookAt(0);
      await vi.advanceTimersByTimeAsync(100);
      expect(loader.delay).toBe(0.1);
      loader.close();
    });

    it("counts the time of a later node for a tenth: 100 ms, then 200 ms, make 0.11 s", async () => {
      vi.useFakeTimers();
      const { loader, lookAt } = timed(100, 200);
      lookAt(0);
      await vi.advanceTimersByTimeAsync(100);
      lookAt(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(loader.delay).toBeCloseTo(0.11, 10);
      loader.close();
    });

    it("does not keep a node whose bytes come after it was given up, and does not say it is loading", async () => {
      vi.useFakeTimers();
      const onChange = vi.fn();
      let answer = (_: ArrayBuffer) => {};
      const { loader, lookAt } = build(
        () => new Promise((resolve) => (answer = resolve)),
        undefined,
        { onChange },
      );
      lookAt(0);
      loader.close();
      answer(new ArrayBuffer(8));
      await flush();
      expect([
        loader.loading,
        loader.takeArrived(),
        onChange.mock.calls,
      ]).toEqual([false, undefined, []]);
    });
  });

  describe("with trees whose nodes can be told apart", () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve));
    const nodeOf = (name: string, parent: GeometryNode | null = null) =>
      ({
        name,
        parent,
        loaded: false,
        wantedIn: 0,
        knownIn: 0,
        children: [],
      }) as unknown as GeometryNode;
    const many = (
      count: number,
      parent: GeometryNode | null = null,
      tag = "n",
    ) => Array.from({ length: count }, (_, i) => nodeOf(`${tag}${i}`, parent));

    /** `reads`: what is asked for, in order; each read ends when `answer` says so, or at once when `at once` is true. */
    const start = (
      most = 100,
      options: {
        atOnce?: boolean;
        onChange?: () => void;
        bring?: Pick<NodePoints, "bring">["bring"];
      } = {},
    ) => {
      const opened = new Set<GeometryNode>();
      const unheld = new Set<GeometryNode>();
      const continuing = new Set<GeometryNode>();
      const closed: GeometryNode[] = [];
      const openCalls: [GeometryNode, unknown][] = [];
      const tree = {
        root: {},
        holds: (node: GeometryNode) => !unheld.has(node),
        isOpen: (node: GeometryNode) => opened.has(node),
        open: (node: GeometryNode, piece: unknown) => {
          opened.add(node);
          openCalls.push([node, piece]);
        },
        close: (node: GeometryNode) => {
          closed.push(node);
          opened.delete(node);
        },
        continues: (node: GeometryNode) => continuing.has(node),
        recordOf: (node: GeometryNode) => ({
          continues: continuing.has(node),
          points: 1,
          place,
          children: [],
        }),
      } as unknown as NodeTree;
      const reads: string[] = [];
      const answers: ((bytes?: ArrayBuffer) => void)[] = [];
      const read: OctreeFiles["read"] = (file) => {
        reads.push(file);
        return options.atOnce
          ? Promise.resolve(
              file === "hierarchy.bin"
                ? piece([[0, 0, 10, 0n, 8n]])
                : new ArrayBuffer(8),
            )
          : new Promise((answer) =>
              answers.push((bytes) => answer(bytes ?? new ArrayBuffer(8))),
            );
      };
      const loader = new NodeLoader(
        {
          files: { read, metadata: () => Promise.reject(new Error()) },
          tree,
          most,
          points: options.bring ? { bring: options.bring } : pointsFrom(read),
        },
        { onChange: options.onChange ?? (() => {}), onLost: () => {} },
      );
      const frame = (nodes: readonly GeometryNode[]) => {
        for (const node of nodes) loader.enqueue(node);
        loader.loadQueued();
      };
      return {
        loader,
        frame,
        reads,
        answers,
        closed,
        openCalls,
        opened,
        unheld,
        continuing,
      };
    };

    it("is not lacking anything before it has asked for a node", () => {
      expect(start().loader.isLacking).toBe(false);
    });

    it("opens the children of a node that it is asked for, once they can be known", () => {
      const { frame, openCalls } = start();
      const [node] = many(1);
      frame([node!]);
      expect(openCalls).toEqual([[node, null]]);
    });

    it("does not open the node that continues in another piece of the hierarchy, before it is read", () => {
      const { frame, openCalls, continuing } = start();
      const [node] = many(1);
      continuing.add(node!);
      frame([node!]);
      expect(openCalls).toEqual([]);
    });

    it("notes a node that the view has, and opens its children", () => {
      const { loader, openCalls } = start();
      const [node] = many(1);
      loader.markSeen(node!);
      expect([node!.knownIn, openCalls]).toEqual([1, [[node, null]]]);
    });

    it("does not open the children of a node that the view has when it continues in another piece", () => {
      const { loader, openCalls, continuing } = start();
      const [node] = many(1);
      continuing.add(node!);
      loader.markSeen(node!);
      expect([node!.knownIn, openCalls]).toEqual([1, []]);
    });

    it("leaves a node alone that the view has, when it is loaded", () => {
      const { loader, openCalls } = start();
      const [node] = many(1);
      node!.loaded = true;
      loader.markSeen(node!);
      expect([node!.knownIn, openCalls]).toEqual([0, []]);
    });

    it("does not ask for a node that is loaded", () => {
      const { frame, reads } = start();
      const [node] = many(1);
      node!.loaded = true;
      frame([node!]);
      expect(reads).toEqual([]);
    });

    it("asks once for a node that is wanted twice in the same frame", () => {
      const { loader, reads } = start();
      const [node] = many(1);
      loader.enqueue(node!);
      loader.enqueue(node!);
      loader.loadQueued();
      expect(reads).toEqual(["octree.bin"]);
    });

    it("opens the children of a node that it cannot ask for yet", () => {
      const { frame, reads, openCalls } = start(0);
      const [node] = many(1);
      frame([node!]);
      expect([reads, openCalls]).toEqual([[], [[node, null]]]);
    });

    it("does not say that a node is loading while the only ones that came wait for the node above", async () => {
      const { frame, loader } = start(100, { atOnce: true });
      const [child] = many(1, nodeOf("parent"));
      frame([child!]);
      await settle();
      expect(loader.loading).toBe(false);
    });

    describe("with more than 300 nodes whose children are known ahead", () => {
      const seen = () => {
        const set = start();
        const nodes = many(305);
        nodes.forEach((node) => set.loader.markSeen(node));
        return { ...set, nodes };
      };

      it("closes the first of those that the view does not have, to have 300", () => {
        const { loader, closed, nodes } = seen();
        loader.loadQueued();
        loader.loadQueued();
        expect(closed).toEqual(nodes.slice(0, 5));
      });

      it("does not close them in the frame that the view has them", () => {
        const { loader, closed } = seen();
        loader.loadQueued();
        expect(closed).toEqual([]);
      });

      it("forgets a node that is loaded or that its parent has forgotten, without closing it", () => {
        const { loader, closed, nodes, unheld } = seen();
        nodes[0]!.loaded = true;
        unheld.add(nodes[1]!);
        loader.loadQueued();
        loader.loadQueued();
        expect(closed).toEqual(nodes.slice(2, 5));
      });

      it("keeps a node that the view wanted in the last frame", () => {
        const { loader, closed, nodes } = seen();
        loader.loadQueued();
        loader.enqueue(nodes[0]!);
        loader.loadQueued();
        expect(closed).toEqual(nodes.slice(1, 6));
      });

      it("keeps a node that the view had in the last frame", () => {
        const { loader, closed, nodes } = seen();
        loader.loadQueued();
        loader.markSeen(nodes[1]!);
        loader.loadQueued();
        expect(closed).toEqual([nodes[0], ...nodes.slice(2, 6)]);
      });

      it("keeps a node that is on its way", () => {
        const { loader, closed, nodes } = seen();
        loader.enqueue(nodes[0]!);
        loader.loadQueued();
        loader.loadQueued();
        expect(closed).toEqual(nodes.slice(1, 6));
      });
    });

    describe("with nodes whose parent is not loaded", () => {
      /** The first node has been handed over, so the line is no longer kept short for it. */
      const afterFirst = async (most: number) => {
        const set = start(most, { atOnce: true });
        const first = nodeOf("first");
        set.frame([first]);
        await settle();
        set.loader.takeArrived();
        const parent = nodeOf("parent");
        return { ...set, parent };
      };

      it("keeps for a node that was not wanted any more none of what arrived", async () => {
        const { frame, reads, loader } = start(100, { atOnce: true });
        const parent = nodeOf("parent");
        const [child] = many(1, parent);
        frame([child!]);
        await settle();
        frame([]);
        frame([child!]);
        expect([reads.length, loader.takeArrived()]).toEqual([2, undefined]);
      });

      it("keeps what arrived of a node that is wanted again at once", async () => {
        const { frame, reads } = start(100, { atOnce: true });
        const parent = nodeOf("parent");
        const [child] = many(1, parent);
        frame([child!]);
        await settle();
        frame([child!]);
        expect(reads.length).toBe(1);
      });

      it("stops asking for them while 24 of them wait for the node above", async () => {
        const { frame, reads, parent } = await afterFirst(100);
        const waiting = many(24, parent);
        const [more] = many(1, parent, "more");
        reads.length = 0;
        frame(waiting);
        await settle();
        frame([...waiting, more!]);
        expect(reads.length).toBe(24);
      });

      it("goes on asking for them while 23 wait", async () => {
        const { frame, reads, parent } = await afterFirst(100);
        const waiting = many(23, parent);
        const [more] = many(1, parent, "more");
        reads.length = 0;
        frame(waiting);
        await settle();
        frame([...waiting, more!]);
        expect(reads.length).toBe(24);
      });

      it("does not count the nodes that wait for a place on the line, when they could be drawn", async () => {
        const { frame, reads, parent } = await afterFirst(100);
        const drawable = many(24, null, "d");
        const [child] = many(1, parent);
        reads.length = 0;
        frame(drawable);
        await settle();
        frame([...drawable, child!]);
        expect(reads.length).toBe(25);
      });

      it("asks for a node that could be drawn although 24 others wait for the node above them", async () => {
        const { frame, reads, parent } = await afterFirst(26);
        const waiting = many(24, parent);
        const [drawable] = many(1, null, "d");
        reads.length = 0;
        frame(waiting);
        await settle();
        frame([...waiting, drawable!]);
        expect(reads.length).toBe(25);
      });
    });

    it("before the first node is handed over, counts only those that cannot be drawn against the few allowed", () => {
      const { frame, reads } = start(100);
      const root = nodeOf("root");
      const children = many(8, root);
      frame([root, ...children.slice(0, 3)]);
      frame([root, ...children]);
      expect(reads.length).toBe(1 + 6);
    });

    it("hands over nothing that its parent has forgotten", async () => {
      const { frame, loader, unheld } = start(100, { atOnce: true });
      const [node] = many(1);
      frame([node!]);
      await settle();
      unheld.add(node!);
      expect(loader.takeArrived()).toBeUndefined();
    });

    it("tells the page when a node has come", async () => {
      const onChange = vi.fn();
      const { frame } = start(100, { atOnce: true, onChange });
      const [node] = many(1);
      frame([node!]);
      await settle();
      expect(onChange).toHaveBeenCalledTimes(1);
    });

    it("does not say that a node is on its way after it is closed", () => {
      const { frame, loader } = start();
      const [node] = many(1);
      frame([node!]);
      expect(loader.loading).toBe(true);
      loader.close();
      expect(loader.loading).toBe(false);
    });

    it("does not say that a node has come after it is closed", async () => {
      const { frame, loader } = start(100, { atOnce: true });
      const [node] = many(1);
      frame([node!]);
      await settle();
      expect(loader.loading).toBe(true);
      loader.close();
      expect(loader.loading).toBe(false);
    });

    it("does not keep the node that came after it was closed, even when it was told nothing of it", async () => {
      const { frame, loader } = start(100, {
        bring: async () => ({ pieces: [], points: 1, frame: {} as never }),
      });
      const [node] = many(1);
      frame([node!]);
      loader.close();
      await settle();
      expect(loader.loading).toBe(false);
    });

    it("opens a node's own piece of the hierarchy when it is read, and tells the page", async () => {
      const onChange = vi.fn();
      const { frame, openCalls, continuing } = start(100, {
        atOnce: true,
        onChange,
      });
      const [node] = many(1);
      continuing.add(node!);
      frame([node!]);
      await settle();
      expect([
        openCalls.length,
        openCalls[0]![1] instanceof HierarchyPiece,
      ]).toEqual([1, true]);
      expect(onChange).toHaveBeenCalledTimes(2);
    });

    it("does not open a piece of the hierarchy that came after the node was given up", async () => {
      const { frame, openCalls, continuing, answers, loader } = start();
      const [node] = many(1);
      continuing.add(node!);
      frame([node!]);
      loader.close();
      answers[0]!(piece([[0, 0, 10, 0n, 8n]]));
      await settle();
      expect(openCalls).toEqual([]);
    });

    it("is not in trouble when the bytes are wrong, however many nodes they are", async () => {
      vi.useFakeTimers();
      const { loader, lookAt } = build(() =>
        Promise.reject(new WrongContent("Wrong.")),
      );
      lookAt(0, 1, 2, 3);
      await vi.advanceTimersByTimeAsync(0);
      expect(loader.inTrouble).toBe(false);
      loader.close();
    });

    it("forgets that a node failed once it has come", async () => {
      vi.useFakeTimers();
      let calls = 0;
      const { loader, lookAt } = build(() => {
        calls++;
        return calls === 3
          ? Promise.resolve(new ArrayBuffer(8))
          : Promise.reject(new Error("Damaged."));
      }, undefined);
      lookAt(0);
      await vi.advanceTimersByTimeAsync(600);
      lookAt(0);
      await vi.advanceTimersByTimeAsync(1100);
      lookAt(0);
      await vi.advanceTimersByTimeAsync(0);
      expect(loader.takeArrived()).toBeDefined();
      lookAt(0);
      await vi.advanceTimersByTimeAsync(3000);
      lookAt(0);
      await vi.advanceTimersByTimeAsync(0);
      lookAt(0);
      expect(loader.isLacking).toBe(false);
      loader.close();
    });
  });

  describe("with a level below the one on its way", () => {
    type Asked = {
      readonly file: string;
      readonly offset: bigint;
      readonly signal: AbortSignal;
      readonly answer: (bytes: ArrayBuffer) => void;
    };
    /** The root's children, each of which begins a piece of its own, with one child. */
    const start = () => {
      class Node {
        readonly children: (Node | null)[] = Array(8).fill(null) as null[];
        readonly oneTimeDisposeHandlers: never[] = [];
        level = 0;
        spacing = 1;
        parent: Node | null = null;
        numPoints = 0;
        loaded = false;
        geometry = null;
        readonly index: number;
        constructor(
          readonly name: string,
          _: unknown,
          readonly boundingBox: THREE.Box3,
        ) {
          this.index = Number(name.slice(-1)) || 0;
        }
      }
      const root = new Node(
        "r",
        null,
        new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(8, 8, 8)),
      );
      const tree = new NodeTree({
        pcoGeometry: {
          root,
          loader: { metadata: { hierarchy: { firstChunkSize: 44 } } },
        },
      } as never);
      tree.open(
        tree.root,
        new HierarchyPiece(
          piece([
            [0, 0b1, 10, 0n, 8n],
            [2, 0, 10, 100n, 44n],
          ]),
        ),
      );
      tree.root.loaded = true;
      const asked: Asked[] = [];
      const read: OctreeFiles["read"] = (file, { offset }, signal) =>
        new Promise((answer) => asked.push({ file, offset, signal, answer }));
      const loader = new NodeLoader(
        {
          files: { metadata: () => Promise.reject(new Error()), read },
          tree,
          most: 4,
          points: pointsFrom(read),
        },
        { onChange: () => {}, onLost: () => {} },
      );
      const settle = () => new Promise((resolve) => setTimeout(resolve));
      const child = tree.root.children[0]!;
      const look = (...nodes: GeometryNode[]) => {
        nodes.forEach((node) => loader.enqueue(node));
        loader.loadQueued();
      };
      return { tree, loader, asked, settle, child, look };
    };
    const ofChild = piece([
      [0, 0b1, 10, 200n, 8n],
      [1, 0, 10, 300n, 8n],
    ]);

    it("asks for a node before the points of the one above it are here, and hands it over after them", async () => {
      const { loader, asked, settle, child, look } = start();
      look(child);
      asked[0]!.answer(ofChild);
      await settle();
      const below = child.children[0]!;
      look(child, below);
      expect(asked.map(({ file, offset }) => [file, offset])).toEqual([
        ["hierarchy.bin", 100n],
        ["octree.bin", 200n],
        ["octree.bin", 300n],
      ]);
      asked[2]!.answer(new ArrayBuffer(8));
      await settle();
      expect(loader.takeArrived()).toBeUndefined();
      asked[1]!.answer(new ArrayBuffer(8));
      await settle();
      const first = loader.takeArrived()!;
      expect(first.node).toBe(child);
      expect(loader.takeArrived()).toBeUndefined();
      (child as { loaded: boolean }).loaded = true;
      expect(loader.takeArrived()!.node).toBe(below);
      expect(loader.loading).toBe(false);
    });

    it("forgets what came ahead when the view leaves it", async () => {
      const { tree, loader, asked, settle, child, look } = start();
      look(child);
      asked[0]!.answer(ofChild);
      await settle();
      look(child, child.children[0]!);
      asked[2]!.answer(new ArrayBuffer(8));
      await settle();
      look();
      (child as { loaded: boolean }).loaded = true;
      expect(loader.takeArrived()).toBeUndefined();
      const below = child.children[0]!;
      tree.close(child);
      expect([
        tree.holds(child),
        tree.holds(below),
        tree.isOpen(child),
      ]).toEqual([true, false, false]);
    });
  });

  it("stops for good when the cloud cannot be read at all", async () => {
    let asked = 0;
    const { look, onLost } = build(() => {
      asked++;
      return Promise.reject(new UnreadableOctree("Gone."));
    });
    look(0);
    await Promise.resolve().then(
      () => new Promise((resolve) => setTimeout(resolve)),
    );
    look(0);
    expect(asked).toBe(4);
    expect(onLost).toHaveBeenCalledTimes(1);
  });
});
