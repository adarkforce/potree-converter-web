import { HierarchyPiece } from "./hierarchyPiece.js";
import type { Loaded, NodePoints } from "./nodePoints.js";
import type { GeometryNode, NodeTree } from "./nodeTree.js";
import { UnreadableOctree, type OctreeFiles } from "../octreeFiles.js";
import { WrongContent } from "../../net/range.js";

export type Arrived = Loaded & { readonly node: GeometryNode };

type Parts = {
  readonly files: OctreeFiles;
  readonly tree: NodeTree;
  readonly points: Pick<NodePoints, "bring">;
  /** Nodes on their way at the same time. */
  readonly most: number;
};

export type LoaderEvents = {
  /** There is something to do in the next frame. */
  readonly onChange: () => void;
  /** Nothing can be read any more. */
  readonly onLost: (reason: UnreadableOctree) => void;
};

/** `left`: when the view stopped needing it, or null while it does. */
type OnItsWay = {
  readonly node: GeometryNode;
  readonly abort: AbortController;
  reading: boolean;
  left: number | null;
};
type Trouble = { readonly times: number; readonly until: number };
const NO_TROUBLE: Trouble = { times: 0, until: 0 };

/** Decoded, and waiting for a node above them that comes later. */
const MOST_WAITING = 24;
/** Nodes that are not loaded and whose children are known all the same. Those in the picture can be more. */
const MOST_AHEAD = 300;
/**
 * Until the first node is handed over, so many nodes that cannot be drawn yet at most share the line with those that can:
 * on a line that is full, the first picture otherwise waits for its node's share among forty others.
 */
const AHEAD_OF_FIRST = 6;
const FIRST_WAIT_MS = 500;
const LONGEST_WAIT_MS = 30_000;
/** A node at the edge of the picture can be needed again at once. After this long, what is on its way is given up. */
const PATIENCE_MS = 700;
/** When others wait for its place, a node the view has left is given up sooner, but not in the frames just after: one at the edge comes back. */
const CROWDED_PATIENCE_MS = 250;
/** Of the wait for a node: the last few count. */
const DELAY_WEIGHT = 0.1;
/** An answer can get lost. After as many in a row, the server does not answer, or this node cannot be read. */
const FAILS_AFTER = 3;

/**
 * Brings the nodes that the view needs, the largest on screen first, a few at a
 * time. The children of a node are asked for as soon as they are known, not when
 * its points are here: over a network, a picture would otherwise take as many
 * waits as the octree has levels. potree-core's own loader finishes what it has begun after the camera has
 * moved on, and asks again in every frame for what has failed.
 */
export class NodeLoader {
  /** The first `count` of them, the most urgent first. A node is among them when its `wantedIn` is this round. The arrays are used again in each frame. */
  private readonly wanted: GeometryNode[] = [];
  private readonly ready: GeometryNode[] = [];
  private count = 0;
  private round = 1;
  private readonly onTheirWay = new Map<GeometryNode, OnItsWay>();
  private readonly arrived = new Map<GeometryNode, Arrived>();
  private readonly ahead = new Set<GeometryNode>();
  private readonly failed = new WeakMap<GeometryNode, Trouble>();
  private server: Trouble = NO_TROUBLE;
  /** A node has been handed over to be drawn. */
  private shown = false;
  private lacking = false;
  private waited = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(
    private readonly parts: Parts,
    private readonly events: LoaderEvents,
  ) {}

  get loading(): boolean {
    if (this.onTheirWay.size > 0) return true;
    for (const node of this.arrived.keys()) if (isNext(node)) return true;
    return false;
  }

  /** Seconds from asking for a node to having its points: what the line and the decoders take now. */
  get delay(): number {
    return this.waited / 1000;
  }

  /** The server has stopped answering, and is asked again from time to time. */
  get inTrouble(): boolean {
    return this.server.times >= FAILS_AFTER;
  }

  /** Some nodes of this view have failed again and again. */
  get isLacking(): boolean {
    return this.lacking;
  }

  /** A node that the view has, without asking for it: its children may become known. */
  markSeen(node: GeometryNode): void {
    if (node.loaded) return;
    node.knownIn = this.round;
    if (!this.parts.tree.continues(node)) this.open(node, null);
  }

  /** Called for each missing node, the most urgent first, between two calls of `loadQueued`. Its children, if they are known, can follow. */
  enqueue(node: GeometryNode): void {
    if (node.loaded || node.wantedIn === this.round) return;
    node.wantedIn = this.round;
    this.wanted[this.count++] = node;
    if (!this.parts.tree.continues(node)) this.open(node, null);
  }

  /** The next node whose points are here, and those of the node above it. */
  takeArrived(): Arrived | undefined {
    for (const arrived of this.arrived.values()) {
      const { node } = arrived;
      const held = this.parts.tree.holds(node);
      if (held && !isNext(node)) continue;
      this.arrived.delete(node);
      if (!held) continue;
      this.shown = true;
      return arrived;
    }
    return undefined;
  }

  /** In each frame while something is on its way: gives up what the view has not needed for a while, also when nothing else waits for its place. */
  giveUpLeft(now = performance.now()): void {
    this.giveUp(now - PATIENCE_MS);
  }

  /** Asks for the nodes wanted since the last call, and gives up those that nobody waits for any more. */
  loadQueued(): void {
    const [now, round, count] = [performance.now(), this.round++, this.count];
    this.count = 0;
    this.forget(round);
    for (const way of this.onTheirWay.values())
      way.left = way.node.wantedIn === round ? null : (way.left ?? now);
    const ready = this.findReady(count, now);
    this.wanted.fill(this.parts.tree.root, 0, count); // or what is dropped would stay in memory
    if (this.closed || ready === 0) return;
    let waiting = 0;
    for (const node of this.arrived.keys()) if (!isNext(node)) waiting++;
    this.makeRoom(ready - this.free(waiting), now - CROWDED_PATIENCE_MS);
    let early = this.shown ? Infinity : AHEAD_OF_FIRST;
    if (!this.shown)
      for (const way of this.onTheirWay.values())
        if (!isNext(way.node)) early--;
    for (let i = 0, free = this.free(waiting); i < ready && free > 0; i++) {
      const node = this.ready[i]!;
      if (!isNext(node) && (waiting >= MOST_WAITING || early-- <= 0)) continue;
      free--;
      void this.load(node);
    }
    this.ready.fill(this.parts.tree.root, 0, ready);
  }

  /** Of those wanted, the ones to ask for now, at the beginning of `ready`. Returns how many. */
  private findReady(count: number, now: number): number {
    let [ready, next] = [0, Infinity];
    this.lacking = false;
    for (let i = 0; i < count; i++) {
      const node = this.wanted[i]!;
      const trouble = this.failed.get(node);
      if (trouble && trouble.times >= FAILS_AFTER) this.lacking = true;
      if (this.onTheirWay.has(node) || this.arrived.has(node)) continue;
      const from = Math.max(this.server.until, trouble?.until ?? 0);
      if (from > now) next = Math.min(next, from);
      else this.ready[ready++] = node;
    }
    if (next < Infinity && !this.closed) this.wakeAt(next);
    return ready;
  }

  private free(waiting: number): number {
    return Math.max(
      0,
      this.parts.most - this.onTheirWay.size - this.arrived.size + waiting,
    );
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    for (const { abort } of this.onTheirWay.values()) abort.abort();
    this.onTheirWay.clear();
    this.arrived.clear();
    this.ahead.clear();
  }

  private open(node: GeometryNode, piece: HierarchyPiece | null): void {
    if (this.parts.tree.isOpen(node)) return;
    this.parts.tree.open(node, piece);
    this.ahead.add(node);
  }

  /** What has been brought or found out ahead of the nodes above it, and is not in the picture any more. */
  private forget(round: number): void {
    const { tree } = this.parts;
    for (const node of this.arrived.keys())
      if (!isNext(node) && node.wantedIn !== round) this.arrived.delete(node);
    for (const node of this.ahead) {
      if (node.loaded || !tree.holds(node)) this.ahead.delete(node);
      else if (
        this.ahead.size > MOST_AHEAD &&
        node.wantedIn !== round &&
        node.knownIn !== round &&
        !this.onTheirWay.has(node) &&
        !this.arrived.has(node)
      ) {
        tree.close(node);
        this.ahead.delete(node);
      }
    }
  }

  /** The picture may be still by then, and nothing would ask again. */
  private wakeAt(time: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(this.events.onChange, time - performance.now() + 1);
  }

  /** Those that the view has left by then. */
  private giveUp(time: number): void {
    for (const way of this.onTheirWay.values()) {
      // What has been read is finished: it is kept for when the camera comes back.
      if (!way.reading || way.left === null || way.left > time) continue;
      way.abort.abort();
      this.onTheirWay.delete(way.node);
    }
  }

  /**
   * When more are ready than there are places: gives up at most `short` of those that the view left before `time`, the
   * one that left it first first. Ready nodes are often many more than the places, so without `time` every node that
   * has just left would go, also one at the edge that comes back in the next frames. What has been read is finished.
   */
  private makeRoom(short: number, time: number): void {
    for (; short > 0; short--) {
      let oldest: OnItsWay | null = null;
      for (const way of this.onTheirWay.values()) {
        if (
          way.reading &&
          way.left !== null &&
          way.left <= time &&
          (oldest === null || way.left < oldest.left!)
        )
          oldest = way;
      }
      if (oldest === null) return;
      oldest.abort.abort();
      this.onTheirWay.delete(oldest.node);
    }
  }

  private async load(node: GeometryNode): Promise<void> {
    const way: OnItsWay = {
      node,
      abort: new AbortController(),
      reading: true,
      left: null,
    };
    const asked = performance.now();
    this.onTheirWay.set(node, way);
    const { signal } = way.abort;
    try {
      const loaded = await this.read(node, signal, () => {
        way.reading = false;
        this.server = NO_TROUBLE;
      });
      this.server = NO_TROUBLE;
      if (!signal.aborted) {
        this.arrived.set(node, { node, ...loaded });
        const waited = performance.now() - asked;
        this.waited =
          this.waited === 0
            ? waited
            : this.waited + (waited - this.waited) * DELAY_WEIGHT;
      }
      this.failed.delete(node);
    } catch (error) {
      if (!signal.aborted) this.fail(node, error, way.reading);
    } finally {
      if (this.onTheirWay.get(node) === way) this.onTheirWay.delete(node);
      if (!this.closed) this.events.onChange();
    }
  }

  private async read(
    node: GeometryNode,
    signal: AbortSignal,
    hasCome: () => void,
  ): Promise<Loaded> {
    const { files, tree } = this.parts;
    const { continues, place } = tree.recordOf(node);
    const piece = continues
      ? this.pieceOf(node, await files.read("hierarchy.bin", place, signal))
      : null;
    signal.throwIfAborted();
    this.open(node, piece);
    if (piece) this.events.onChange();
    return this.parts.points.bring(node, tree.recordOf(node), signal, hasCome);
  }

  /** The first piece decides whether there is a cloud at all. Another one can be damaged. */
  private pieceOf(node: GeometryNode, bytes: ArrayBuffer): HierarchyPiece {
    try {
      return new HierarchyPiece(bytes);
    } catch (cause) {
      throw node === this.parts.tree.root
        ? new UnreadableOctree(
            "The files of this cloud are damaged, or do not belong together.",
            { cause },
          )
        : new WrongContent("A piece of the hierarchy is damaged.", { cause });
    }
  }

  private fail(
    node: GeometryNode,
    error: unknown,
    whileReading: boolean,
  ): void {
    if (error instanceof UnreadableOctree) {
      this.close();
      this.events.onLost(error);
      return;
    }
    const later = ({ times }: Trouble): Trouble => {
      const wait = Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** times);
      return { times: times + 1, until: performance.now() + wait };
    };
    this.failed.set(node, later(this.failed.get(node) ?? NO_TROUBLE));
    if (error instanceof WrongContent) {
      this.server = NO_TROUBLE;
      return;
    }
    // Those asked for before the pause began fail during it, which says nothing new.
    if (!whileReading || performance.now() < this.server.until) return;
    const { times } = this.server;
    this.server =
      times + 1 >= FAILS_AFTER
        ? later(this.server)
        : { times: times + 1, until: 0 };
  }
}

/** The node above it is there, so that it can be drawn. */
function isNext({ parent }: GeometryNode): boolean {
  return parent === null || parent.loaded;
}
