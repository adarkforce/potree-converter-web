import { describe, expect, it, vi } from "vitest";
import { NodeMemory } from "../src/viewer/nodes/nodeMemory.js";
import { NodeTree, type GeometryNode } from "../src/viewer/nodes/nodeTree.js";

function nodeOf(name: string, parent: GeometryNode | null): GeometryNode {
  const node = {
    name,
    parent,
    index: 0,
    loaded: true,
    children: [] as GeometryNode[],
    numPoints: 1,
    dispose: vi.fn(() => {
      node.loaded = false;
    }),
  };
  (parent?.children as GeometryNode[] | undefined)?.push(
    node as unknown as GeometryNode,
  );
  return node as unknown as GeometryNode;
}

describe("NodeMemory", () => {
  const draw = (memory: NodeMemory, nodes: readonly GeometryNode[]) => {
    for (const node of nodes) memory.touch(node);
    memory.freeMemory();
  };
  const build = () => {
    const root = nodeOf("r", null);
    const tree = {
      root,
      close: (node: GeometryNode) => {
        (node.children as GeometryNode[]).length = 0;
      },
    } as unknown as NodeTree;
    return { root, memory: new NodeMemory(tree, 100) };
  };

  it("frees what was drawn longest ago, and what is below it, and keeps what is drawn", () => {
    const { root, memory } = build();
    const [old, recent] = [nodeOf("r0", root), nodeOf("r1", root)];
    const below = nodeOf("r00", old);
    for (const node of [root, old, below, recent]) memory.add(node, 40);
    draw(memory, [root, old, below]);
    expect(recent.loaded).toBe(false);
    const next = nodeOf("r2", root);
    memory.add(next, 40);
    draw(memory, [root, next]);
    expect([root.loaded, next.loaded, below.loaded]).toEqual([
      true,
      true,
      false,
    ]);
    expect(memory.bytes).toBeLessThanOrEqual(100);
  });

  it("makes room with what is not drawn, never with what is", () => {
    const { root, memory } = build();
    const [drawn, old] = [nodeOf("r0", root), nodeOf("r1", root)];
    for (const node of [root, drawn, old]) memory.add(node, 30);
    draw(memory, [root, drawn]);
    expect(memory.dropOldest()).toBe(true);
    expect([old.loaded, drawn.loaded, root.loaded]).toEqual([
      false,
      true,
      true,
    ]);
    expect(memory.dropOldest()).toBe(false);
    expect(memory.limit).toBe(100);
  });

  it("keeps where the camera flies to longer than what it has left", () => {
    const { root, memory } = build();
    const [left, there] = [nodeOf("r0", root), nodeOf("r1", root)];
    memory.add(root, 10);
    memory.add(there, 40);
    memory.add(left, 40);
    draw(memory, [root]);
    memory.keep(there);
    memory.add(nodeOf("r2", root), 30);
    draw(memory, [root]);
    expect([there.loaded, left.loaded]).toEqual([true, false]);
  });

  /** The camera stood at a place, passed a way, and came back: each a node of 40 in a memory of 100. */
  const stoodPassedAndBack = () => {
    const { root, memory } = build();
    const [place, way, back] = [
      nodeOf("r0", root),
      nodeOf("r1", root),
      nodeOf("r2", root),
    ];
    memory.add(root, 10);
    memory.add(place, 40);
    draw(memory, [root, place]);
    memory.atRest = false;
    memory.add(way, 40);
    draw(memory, [root, way]);
    // Plain LRU would free the place, drawn longest ago; the way goes instead.
    memory.add(back, 40);
    draw(memory, [root, back]);
    return { root, memory, place, way, back };
  };

  it("keeps a place where the camera stood longer than what it passed later on the way", () => {
    const { place, way, back } = stoodPassedAndBack();
    expect([place.loaded, way.loaded, back.loaded]).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("frees the oldest place once only places are left", () => {
    const { root, memory, place, back } = stoodPassedAndBack();
    memory.atRest = true;
    const later = nodeOf("r3", root);
    memory.add(later, 40);
    draw(memory, [root, back, later]);
    expect([place.loaded, back.loaded, later.loaded]).toEqual([
      false,
      true,
      true,
    ]);
  });

  it("counts the points that it holds, which tell what one of them takes", () => {
    const { root, memory } = build();
    const [a, b] = [nodeOf("r0", root), nodeOf("r1", root)];
    memory.add(root, 10, 1);
    memory.add(a, 40, 1000);
    memory.add(b, 40, 3000);
    draw(memory, [root, a]);
    expect(memory.dropOldest()).toBe(true);
    expect([memory.points, memory.bytes]).toEqual([1001, 50]);
  });

  it("frees nodes that arrived after the camera had gone", () => {
    const { root, memory } = build();
    memory.add(root, 10);
    for (let i = 0; i < 50; i++) {
      memory.add(nodeOf(`r${i}`, root), 30);
      draw(memory, [root]);
    }
    expect(memory.bytes).toBeLessThanOrEqual(100);
  });

  it("keeps a node that is asked to be kept after the others, so that it goes last", () => {
    const { root, memory } = build();
    const [a, b] = [nodeOf("r0", root), nodeOf("r1", root)];
    for (const node of [root, a, b]) memory.add(node, 10);
    draw(memory, [root]);
    memory.keep(a);
    expect(memory.dropOldest()).toBe(true);
    expect([a.loaded, b.loaded]).toEqual([true, false]);
    expect(memory.dropOldest()).toBe(true);
    expect(a.loaded).toBe(false);
  });

  it("frees what is over a lower limit, once it is lowered", () => {
    const { root, memory } = build();
    const a = nodeOf("r0", root);
    memory.add(root, 10);
    memory.add(a, 40);
    memory.limitTo(30);
    draw(memory, [root]);
    expect([a.loaded, memory.limit]).toEqual([false, 30]);
  });

  it("does not move a node that is drawn now when it is asked to be kept", () => {
    const { root, memory } = build();
    const [a, b] = [nodeOf("r0", root), nodeOf("r1", root)];
    for (const node of [root, a, b]) memory.add(node, 10);
    draw(memory, [root, a, b]);
    memory.keep(b);
    draw(memory, [root]);
    expect(memory.dropOldest()).toBe(true);
    expect([a.loaded, b.loaded]).toEqual([true, false]);
  });

  it("goes on when it is asked to keep a node that is not in memory", () => {
    const { root, memory } = build();
    memory.add(root, 10);
    expect(() => memory.keep(nodeOf("r0", root))).not.toThrow();
  });

  it("does not free what is drawn when it is asked to free memory again without a new look", () => {
    const { root, memory } = build();
    const a = nodeOf("r0", root);
    memory.add(root, 10);
    memory.add(a, 60);
    draw(memory, [root, a]);
    memory.limitTo(30);
    memory.freeMemory();
    expect([root.loaded, a.loaded]).toEqual([true, true]);
  });

  it("goes on when a drawn node is not in memory", () => {
    const { root, memory } = build();
    memory.add(root, 10);
    memory.touch(nodeOf("r0", root));
    expect(() => memory.freeMemory()).not.toThrow();
  });

  it("does not free anything when the bytes are exactly the limit", () => {
    const { root, memory } = build();
    const [a, b] = [nodeOf("r0", root), nodeOf("r1", root)];
    memory.add(root, 10);
    memory.add(a, 40);
    memory.add(b, 50);
    draw(memory, [root]);
    expect([a.loaded, b.loaded, memory.bytes]).toEqual([true, true, 100]);
  });

  it("never frees the root, though it is not drawn", () => {
    const { root, memory } = build();
    const a = nodeOf("r0", root);
    memory.add(root, 60);
    memory.add(a, 60);
    draw(memory, [a]);
    expect([root.loaded, a.loaded, memory.dropOldest()]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("takes a node out of memory once, however often it is removed", () => {
    const { root, memory } = build();
    const a = nodeOf("r0", root);
    memory.add(root, 10);
    memory.add(a, 40);
    memory.remove(a);
    memory.remove(a);
    expect(memory.bytes).toBe(10);
  });

  it("goes on when a node that is removed was not in memory", () => {
    const { root, memory } = build();
    memory.add(root, 10);
    memory.remove(nodeOf("r0", root));
    expect(memory.bytes).toBe(10);
  });

  it("frees a node's loaded children with it, and not the children that are not loaded, nor the places that are empty", () => {
    const { root, memory } = build();
    const a = nodeOf("r0", root);
    const loaded = nodeOf("r00", a);
    const notLoaded = nodeOf("r01", a);
    notLoaded.loaded = false;
    (a.children as (GeometryNode | null)[]).push(null);
    for (const node of [root, a, loaded]) memory.add(node, 10);
    draw(memory, [root]);
    memory.dropOldest();
    expect([a.loaded, loaded.loaded]).toEqual([false, false]);
    expect(
      (notLoaded.dispose as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBe(0);
  });

  it("tells the tree to forget what it frees", () => {
    const root = nodeOf("r", null);
    const a = nodeOf("r0", root);
    const close = vi.fn();
    const memory = new NodeMemory({ root, close } as unknown as NodeTree, 100);
    memory.add(root, 10);
    memory.add(a, 10);
    draw(memory, [root]);
    memory.dropOldest();
    expect(close.mock.calls).toEqual([[a]]);
  });
});
