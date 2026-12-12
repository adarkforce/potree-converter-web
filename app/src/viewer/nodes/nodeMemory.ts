import type { GeometryNode, NodeTree } from "./nodeTree.js";

/** A node in the list, or the list's own two ends in one. */
type Kept = {
  readonly node: GeometryNode | null;
  readonly bytes: number;
  readonly points: number;
  round: number;
  stood: boolean;
  before: Kept;
  after: Kept;
};

/**
 * The nodes in memory, up to a number of bytes. It takes the place of
 * potree-core's own list, which counts points, whatever each of them takes, and
 * never frees a node that arrived too late to be drawn.
 *
 * Two lists, as a segmented LRU: the nodes of a place where the camera stood, and
 * those it only passed on the way. Those passed go first, the oldest first: a move
 * that sweeps through many nodes does not push out the place it began from, or
 * the one it comes back to.
 */
export class NodeMemory {
  private readonly kept = new Map<GeometryNode, Kept>();
  /** After each end the ones drawn longest ago come first, and a node after those below it. */
  private readonly passed = makeEnds();
  private readonly stood = makeEnds();
  /** The camera stands still in this frame: what it draws is a place, and is kept longer. */
  atRest = true;
  /** The first `count` of them. The array is used again in each frame. */
  private readonly drawn: GeometryNode[] = [];
  private count = 0;
  private round = 0;
  private taken = 0;
  private held = 0;

  constructor(
    private readonly tree: NodeTree,
    private most: number,
  ) {}

  get bytes(): number {
    return this.taken;
  }

  /** Of the nodes in memory. */
  get points(): number {
    return this.held;
  }

  get limit(): number {
    return this.most;
  }

  /** The nodes drawn now stay all the same. */
  limitTo(bytes: number): void {
    this.most = bytes;
  }

  /** A node that has just arrived. */
  add(node: GeometryNode, bytes: number, points = 0): void {
    const { passed } = this;
    this.taken += bytes;
    this.held += points;
    const kept = {
      node,
      bytes,
      points,
      round: this.round,
      stood: false,
      before: passed,
      after: passed,
    };
    this.kept.set(node, kept);
    putLast(passed, kept);
  }

  /** potree-core calls this for each node it draws, parents first. */
  touch(node: GeometryNode): void {
    this.drawn[this.count++] = node;
  }

  /** A node that a view will soon need, as where the camera flies to: it goes last of those that may go, without being kept whatever it takes. */
  keep(node: GeometryNode): void {
    const kept = this.kept.get(node);
    if (!kept || kept.round === this.round) return;
    takeOut(kept);
    putLast(kept.stood ? this.stood : this.passed, kept);
  }

  /** Frees the node that goes first. False when everything is drawn now. */
  dropOldest(): boolean {
    const first = this.oldestIn(this.passed) ?? this.oldestIn(this.stood);
    if (first) this.drop(first);
    return first !== null;
  }

  /** potree-core calls this after each look at what has to be drawn. */
  freeMemory(): void {
    if (this.count > 0) this.round++;
    const { count } = this;
    while (this.count > 0) {
      const kept = this.kept.get(this.drawn[--this.count]!);
      if (!kept) continue;
      kept.round = this.round;
      kept.stood ||= this.atRest;
      takeOut(kept);
      putLast(kept.stood ? this.stood : this.passed, kept);
    }
    this.drawn.fill(this.tree.root, 0, count); // or what is dropped would stay in memory
    // What is drawn now stays, whatever it takes: the point budget limits that.
    while (this.taken > this.most && this.dropOldest());
  }

  /** Of one list, the node drawn longest ago that may go, or null when the rest are drawn now. */
  private oldestIn(ends: Kept): GeometryNode | null {
    for (
      let first = ends.after;
      first.node && first.round !== this.round;
      first = first.after
    )
      if (first.node !== this.tree.root) return first.node;
    return null;
  }

  /** potree-core calls this for each node of a cloud that is closed. */
  remove(node: GeometryNode): void {
    const kept = this.kept.get(node);
    if (!kept) return;
    this.taken -= kept.bytes;
    this.held -= kept.points;
    this.kept.delete(node);
    takeOut(kept);
  }

  private drop(node: GeometryNode): void {
    for (const child of node.children) if (child?.loaded) this.drop(child);
    node.dispose();
    this.remove(node);
    this.tree.close(node);
  }
}

function makeEnds(): Kept {
  const ends = { node: null, bytes: 0, points: 0, round: 0 } as unknown as Kept;
  ends.before = ends.after = ends;
  return ends;
}

function putLast(ends: Kept, kept: Kept): void {
  kept.before = ends.before;
  kept.after = ends;
  kept.before.after = kept;
  ends.before = kept;
}

function takeOut({ before, after }: Kept): void {
  before.after = after;
  after.before = before;
}
