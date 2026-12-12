import type { Box, Frame, Triple } from "../points/frame.js";
import type { Packed } from "../points/decoder.js";
import {
  PROXY,
  RECORD_BYTES,
  writeRecord,
} from "potree-converter-web/internal/hierarchy";
import { fetchAgain } from "../net/retry.js";
import type { Place } from "../net/range.js";
import { readPart, rotated } from "../net/readPart.js";
import { UnreadableOctree, type OctreeFiles } from "../viewer/octreeFiles.js";
import { CopcIndex, type CopcNode } from "./copcIndex.js";
import { CopcPoints } from "./copcPoints.js";
import {
  countryOf,
  listOf,
  type Country,
  type UnitGrid,
  type CopcFile,
} from "./countryList.js";
import {
  boxOf,
  cellOf,
  childOf,
  depthAt,
  isInside,
  numberOf,
  partsIn,
  shareIn,
  type Cell,
  type Part,
} from "./countryOctree.js";
import { Nearby } from "./nearby.js";

/** Of the files that were looked into last. Each takes up to a few megabytes. */
const INDEXES_KEPT = 64;
/** For a node whose record is on a page that has not been read. */
const USUAL_POINTS = 40_000;
/** Points of a file's octree are this part of its side apart. */
const SPACING = 147;
const THOUSANDTHS = 1000;
/** Potree's types of a hierarchy record, besides PROXY: a node with children, and one without. */
const NORMAL = 0;
const LEAF = 1;

export const ATTRIBUTES = [
  { name: "position", type: "int32", size: 12, numElements: 3 },
  { name: "intensity", type: "uint16", size: 2, numElements: 1, max: 65_535 },
  { name: "return number", type: "uint8", size: 1, numElements: 1, max: 15 },
  {
    name: "number of returns",
    type: "uint8",
    size: 1,
    numElements: 1,
    max: 15,
  },
  { name: "classification", type: "uint8", size: 1, numElements: 1, max: 255 },
];

type Found = {
  /** The files that share space with the cell, among which are those of its children: their numbers in the country's table. */
  readonly files: readonly number[];
  readonly nodes: readonly { readonly part: Part; readonly node: CopcNode }[];
  /** Those that the cell's nodes were looked up in. Held here: in the meantime other cells may have pushed them out of the ones kept. */
  readonly indexes: ReadonlyMap<CopcFile, CopcIndex>;
};

/**
 * All files of a country as one octree, which is nowhere: a node is put together
 * when the viewer asks for it, from the nodes of the files that are in its box.
 * From far away they are those of the overview, a file with some points of each.
 */
export class CountryFiles implements OctreeFiles {
  /** About 50 MB. */
  readonly enoughPoints = 4_000_000;
  /** Those looked into longest ago first. */
  private readonly indexes = new Map<CopcFile, CopcIndex>();

  private readonly nearby: Nearby;
  /** Stops reading indexes once the country is not shown, or will not be. */
  private readonly closing = new AbortController();

  private constructor(
    private readonly country: Country,
    private readonly workers: CopcPoints,
  ) {
    // No index page is read ahead of the viewer: it made no first picture sooner (`docs/performance.md`, Network).
    this.nearby = new Nearby(
      country.files,
      country.corner,
      country.side,
      2 ** country.filesFrom,
    );
  }

  static async open(address: string, workers: number): Promise<CountryFiles> {
    // One worker starts while the list comes, and only one: the others start when nodes need them. Started together, each
    // fetches and compiles points.wasm while the overview's header and index come, and the first picture comes later
    // (`docs/performance.md`, Network).
    const points = new CopcPoints(workers).warm(1);
    try {
      const response = await fetchAgain(address);
      const country = response.ok
        ? await listOf(response)
            .then(countryOf)
            .catch(() => null)
        : null;
      if (!country)
        throw new UnreadableOctree("This country is not known here.");
      return new CountryFiles(country, points);
    } catch (error) {
      points.close();
      throw error;
    }
  }

  get bytesRead(): number {
    return this.workers.bytesRead;
  }

  async metadata(): Promise<Response> {
    const { name, corner, side, files, top, filesFrom } = this.country;
    // A few echoes are far below the ground or above it. The cube has no room for those.
    const ends = (
      pick: "min" | "max",
      furthest: (...values: number[]) => number,
    ) =>
      files[pick].map((column) =>
        column.reduce(
          (end, value) => furthest(end, value),
          pick === "min" ? Infinity : -Infinity,
        ),
      );
    const [min, max] = [ends("min", Math.min), ends("max", Math.max)];
    let points = 0;
    for (let file = 0; file < files.count; file++)
      points += files.pointsOf(file);
    return Response.json({
      version: "2.0",
      name,
      description: "",
      projection: "",
      encoding: "DEFAULT",
      points,
      hierarchy: { firstChunkSize: 1, stepSize: 1, depth: filesFrom + 8 },
      offset: [0, 0, 0],
      scale: [1 / THOUSANDTHS, 1 / THOUSANDTHS, 1 / THOUSANDTHS],
      spacing: side / SPACING,
      boundingBox: { min: corner, max: corner.map((value) => value + side) },
      attributes: ATTRIBUTES.map((attribute) => ({
        ...attribute,
        description: "",
        elementSize: attribute.size / attribute.numElements,
        min:
          attribute.name === "position"
            ? [min[0], min[1], Math.max(min[2]!, corner[2])]
            : [0],
        max:
          attribute.name === "position"
            ? [max[0], max[1], top]
            : [attribute.max],
        scale: [1],
        offset: [0],
      })),
    });
  }

  /** Of the hierarchy, which is all that there is to read here: the points come packed. */
  async read(
    _: string,
    { offset }: Place,
    signal: AbortSignal,
  ): Promise<ArrayBuffer> {
    const cell = cellOf(offset);
    const found = await this.nodesIn(cell, boxOf(this.country, cell));
    signal.throwIfAborted();
    return this.recordsOf(cell, found);
  }

  async points(
    { offset }: Place,
    frame: Frame,
    forWebGL: boolean,
    signal: AbortSignal,
    hasCome: () => void,
  ): Promise<readonly Packed[]> {
    const cell = cellOf(offset);
    const box = boxOf(this.country, cell);
    const { nodes } = await this.nodesIn(cell, box);
    signal.throwIfAborted();
    // Of each file's node: when the last one's bytes are here, the cell's are.
    let coming = nodes.length;
    const oneHasCome = () => {
      if (--coming === 0) hasCome();
    };
    if (coming === 0) hasCome();
    const pieces = await Promise.all(
      nodes.map(({ part, node }) => {
        const { grid } = part.file;
        // In the file's whole numbers, which can be other than the viewer's.
        const [min, max] = [box.min, box.max].map((corner) =>
          corner.map(
            (value, axis) => (value - grid.offset[axis]!) * grid.units[axis]!,
          ),
        ) as unknown as [Triple, Triple];
        return this.workers.read(
          {
            file: part.file,
            node,
            min,
            max,
            frame: frameIn(frame, grid),
            forWebGL,
            shared: !isInside(part, box),
          },
          signal,
          oneHasCome,
        );
      }),
    );
    return pieces.filter((piece) => piece.points > 0);
  }

  close(): void {
    this.closing.abort(new Error("The cloud is closed."));
    this.workers.close();
  }

  /** `files`: those that share space with it. */
  private partsOf(cell: Cell, box: Box, files: readonly number[]): Part[] {
    const copcFiles =
      cell.level < this.country.filesFrom
        ? [this.country.overview]
        : files.map((file) => this.country.files.copcFile(file));
    return copcFiles.flatMap((copcFile) => {
      const depth = depthAt(this.country, cell.level, copcFile.side);
      return depth < 0 ? [] : partsIn(copcFile, depth, box);
    });
  }

  private async nodesIn(cell: Cell, box: Box): Promise<Found> {
    const files = this.nearby.in(box);
    const parts = this.partsOf(cell, box, files);
    const indexes = new Map(
      parts.map(({ file }) => [file, this.indexOf(file)]),
    );
    const nodes = await Promise.all(
      parts.map(async (part) => {
        const node = await indexes
          .get(part.file)!
          .open(part.depth, part.x, part.y, part.z);
        return node && node.points > 0 ? [{ part, node }] : [];
      }),
    );
    return { files, nodes: nodes.flat(), indexes };
  }

  private recordsOf(cell: Cell, found: Found): ArrayBuffer {
    const { nodes } = found;
    const box = boxOf(this.country, cell);
    const children = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((octant) => {
      const child = childOf(cell, octant);
      const points = this.pointsExpected(child, found);
      return points === null ? [] : [{ octant, child, points }];
    });
    const own = nodes.reduce(
      (sum, { part, node }) => sum + node.points * shareIn(part, box),
      0,
    );
    return cellRecords(
      cell,
      { points: own, hasNodes: nodes.length > 0 },
      children,
    );
  }

  /** About how many points a cell has, or null when there is nothing in it nor below it. `above`: what was found for the cell above, which has been read. */
  private pointsExpected(cell: Cell, above: Found): number | null {
    const box = boxOf(this.country, cell);
    const { filesFrom, overview } = this.country;
    const { indexes } = above;
    const below = above.files.filter((file) =>
      this.country.files.overlaps(file, box),
    );
    if (below.length === 0) return null;
    const known = this.partsOf(cell, box, below).filter(
      ({ file, depth, x, y, z }) =>
        depth === 0 || indexes.get(file)?.has(depth, x, y, z),
    );
    // Above the files, a cell leads to them, whatever the overview has there. So does one that is larger than a file.
    const leads =
      cell.level < filesFrom ||
      below.some(
        (file) =>
          depthAt(this.country, cell.level, this.country.files.side[file]!) < 0,
      );
    if (known.length === 0 && !leads) return null;
    return known.reduce((sum, part) => {
      const points =
        indexes.get(part.file)?.peek(part.depth, part.x, part.y, part.z)
          ?.points ?? -1;
      return (
        sum +
        (points < 0 ? (part.file === overview ? 0 : USUAL_POINTS) : points) *
          shareIn(part, box)
      );
    }, 0);
  }

  private indexOf(file: CopcFile): CopcIndex {
    const index =
      this.indexes.get(file) ??
      new CopcIndex(file.index, (place) =>
        readPart(
          rotated(file.addresses, place.offset),
          place,
          this.closing.signal,
        ),
      );
    this.indexes.delete(file);
    this.indexes.set(file, index);
    for (const old of this.indexes.keys()) {
      if (this.indexes.size <= INDEXES_KEPT) break;
      if (old !== this.country.overview) this.indexes.delete(old);
    }
    return index;
  }
}

/**
 * The frame for points in a file's own whole numbers. The viewer's is for thousandths of a metre from 0, which the files
 * of the Netherlands have; the files of Denmark begin 5,000 km north of it, and its overview has hundredths.
 */
export function frameIn(frame: Frame, { units, offset }: UnitGrid): Frame {
  if (
    units.every((unit) => unit === THOUSANDTHS) &&
    offset.every((value) => value === 0)
  )
    return frame;
  const numbers = frame.numbers.slice();
  for (let axis = 0; axis < 3; axis++) {
    const scale = numbers[axis]!;
    numbers[axis] = (scale * THOUSANDTHS) / units[axis]!;
    numbers[3 + axis] =
      numbers[3 + axis]! + scale * offset[axis]! * THOUSANDTHS;
  }
  return { ...frame, numbers };
}

/** The records of a cell and of its children, each of which begins a piece of its own. `hasNodes`: some file has points for the cell itself. */
function cellRecords(
  cell: Cell,
  own: { readonly points: number; readonly hasNodes: boolean },
  children: readonly {
    readonly octant: number;
    readonly child: Cell;
    readonly points: number;
  }[],
): ArrayBuffer {
  const view = new DataView(
    new ArrayBuffer(RECORD_BYTES * (1 + children.length)),
  );
  const write = (
    record: number,
    type: number,
    mask: number,
    points: number,
    of: Cell,
    size: bigint,
  ) =>
    writeRecord(view, record, {
      type,
      mask,
      points: Math.round(points),
      offset: numberOf(of),
      size,
    });
  write(
    0,
    children.length > 0 ? NORMAL : LEAF,
    children.reduce((mask, { octant }) => mask | (1 << octant), 0),
    own.points,
    cell,
    own.hasNodes ? 1n : 0n,
  );
  children.forEach(({ child, points }, i) =>
    write(i + 1, PROXY, 0, points, child, 1n),
  );
  return view.buffer;
}
