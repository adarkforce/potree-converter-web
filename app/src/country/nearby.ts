import type { Box, Triple } from "../points/frame.js";
import type { FileTable } from "./fileTable.js";

/** More squares than this part of the files: each file is asked instead. */
const MOST_SQUARES = 1 / 16;
/** Squares along a side, at most: 4 MB of where each begins. */
const MOST_ALONG = 1024;

/**
 * A country's files by where they are, seen from above, in squares about as large as a file:
 * a node asks only those near it, and not all 50,000. The files of each square follow one another in one array.
 */
export class Nearby {
  private readonly size: number;
  private readonly along: number;
  /** Where the files of each square begin in `files`, and where the last ends. */
  private readonly starts: Uint32Array;
  private readonly files: Int32Array;

  constructor(
    private readonly table: FileTable,
    private readonly corner: Triple,
    side: number,
    along: number,
  ) {
    this.along = Math.min(along, MOST_ALONG);
    this.size = side / this.along;
    this.starts = new Uint32Array(this.along * this.along + 1);
    // Counted first, then put in place: no array for each square.
    this.each((square) => this.starts[square + 1]!++);
    for (let i = 1; i < this.starts.length; i++)
      this.starts[i]! += this.starts[i - 1]!;
    this.files = new Int32Array(this.starts[this.starts.length - 1]!);
    const next = this.starts.slice(0, -1);
    this.each((square, file) => (this.files[next[square]!++] = file));
  }

  /** The files that share space with a box, by their number in the table. */
  in(box: Box): number[] {
    const { table } = this;
    const [x0, x1, y0, y1] = this.range(
      box.min[0],
      box.max[0],
      box.min[1],
      box.max[1],
    );
    const found: number[] = [];
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > table.count * MOST_SQUARES) {
      for (let file = 0; file < table.count; file++)
        if (table.overlaps(file, box)) found.push(file);
      return found;
    }
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const square = y * this.along + x;
        for (let at = this.starts[square]!; at < this.starts[square + 1]!; at++)
          if (table.overlaps(this.files[at]!, box)) found.push(this.files[at]!);
      }
    }
    // A file in more than one square of the box is found more than once.
    return x0 === x1 && y0 === y1 ? found : [...new Set(found)];
  }

  private each(visit: (square: number, file: number) => void): void {
    const { min, max } = this.table;
    for (let file = 0; file < this.table.count; file++) {
      const [x0, x1, y0, y1] = this.range(
        min[0][file]!,
        max[0][file]!,
        min[1][file]!,
        max[1][file]!,
      );
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) visit(y * this.along + x, file);
    }
  }

  private range(
    xMin: number,
    xMax: number,
    yMin: number,
    yMax: number,
  ): [x0: number, x1: number, y0: number, y1: number] {
    const at = (value: number, axis: 0 | 1) =>
      Math.min(
        this.along - 1,
        Math.max(0, Math.floor((value - this.corner[axis]) / this.size)),
      );
    return [at(xMin, 0), at(xMax, 0), at(yMin, 1), at(yMax, 1)];
  }
}
