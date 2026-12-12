import type { Box, Triple } from "../points/frame.js";
import type { UnitGrid, CopcFile } from "./countryList.js";

/** What is known of each file of a country, a column for each thing, as the list has it. */
export type Columns = Readonly<Record<string, Float64Array>>;

/**
 * A country's files, as columns: a file's CopcFile is made when a node near it is asked for, and kept.
 * 50,000 objects at once took the page's thread 40 to 65 ms.
 */
export class FileTable {
  readonly count: number;
  /** Of each file's points, in metres. */
  readonly min: readonly [Float64Array, Float64Array, Float64Array];
  readonly max: readonly [Float64Array, Float64Array, Float64Array];
  /** Of each file's octree, in metres. */
  readonly side: Float64Array;
  private readonly made: (CopcFile | undefined)[] = [];
  /** Files with the same grid share it. */
  private readonly grids = new Map<string, UnitGrid>();

  /** `corner`: of the country, from which the columns have millimetres. */
  constructor(
    private readonly columns: Columns,
    corner: Triple,
    private readonly folders: readonly string[],
    private readonly nameOf: (file: number) => string,
  ) {
    this.count = columns.points!.length;
    const metres = (column: Float64Array, axis: number) => {
      for (let i = 0; i < column.length; i++)
        column[i] = corner[axis]! + column[i]! / 1000;
      return column;
    };
    this.min = [
      metres(columns.minX!, 0),
      metres(columns.minY!, 1),
      metres(columns.minZ!, 2),
    ];
    this.max = [
      metres(columns.maxX!, 0),
      metres(columns.maxY!, 1),
      metres(columns.maxZ!, 2),
    ];
    this.side = columns.side!.map((value) => value / 1000);
  }

  /** The file shares space with a cell's box. A point at the file's `max` is in it, one at the box's `max` is not. */
  overlaps(file: number, { min, max }: Box): boolean {
    const [low, high] = [this.min, this.max];
    return (
      low[0][file]! < max[0] &&
      min[0] <= high[0][file]! &&
      low[1][file]! < max[1] &&
      min[1] <= high[1][file]! &&
      low[2][file]! < max[2] &&
      min[2] <= high[2][file]!
    );
  }

  pointsOf(file: number): number {
    return (
      this.columns.pointsGiga![file]! * 2 ** 30 + this.columns.points![file]!
    );
  }

  copcFile(file: number): CopcFile {
    return (this.made[file] ??= this.make(file));
  }

  private make(file: number): CopcFile {
    const { columns: c, folders, nameOf } = this;
    const min: Triple = [
      this.min[0][file]!,
      this.min[1][file]!,
      this.min[2][file]!,
    ];
    return {
      // Made when asked for: 50,000 files at six addresses would be 300,000 strings.
      get addresses() {
        const own = nameOf(file);
        return folders.map((folder) => folder + own);
      },
      points: this.pointsOf(file),
      format: c.format![file]!,
      recordBytes: c.recordBytes![file]!,
      grid: this.gridOf(file),
      min,
      max: [this.max[0][file]!, this.max[1][file]!, this.max[2][file]!],
      corner: min,
      side: this.side[file]!,
      index: {
        offset: c.indexAtGB![file]! * 2 ** 30 + c.indexAt![file]!,
        size: c.indexSize![file]!,
      },
    };
  }

  private gridOf(file: number): UnitGrid {
    const values = [
      "unitsX",
      "unitsY",
      "unitsZ",
      "offsetX",
      "offsetY",
      "offsetZ",
    ].map((column) => this.columns[column]![file]!);
    const key = values.join(" ");
    const grid = this.grids.get(key) ?? {
      units: values.slice(0, 3) as unknown as Triple,
      offset: values.slice(3) as unknown as Triple,
    };
    this.grids.set(key, grid);
    return grid;
  }
}
