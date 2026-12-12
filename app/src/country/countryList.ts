import type { Triple } from "../points/frame.js";
import { FileTable } from "./fileTable.js";

/** How a file's whole numbers become coordinates: `units` of them in a metre, from `offset`. The inverse of the scale in `Grid` (points/frame.ts): whole, so that nothing is rounded. */
export type UnitGrid = { readonly units: Triple; readonly offset: Triple };

/** A COPC file: a LAZ file whose points are in the order of an octree. */
export type CopcFile = {
  /** The same file at each. Browsers read six things at a time from one site. */
  readonly addresses: readonly string[];
  readonly points: number;
  /** Point format 6, 7 or 8. */
  readonly format: number;
  readonly recordBytes: number;
  readonly grid: UnitGrid;
  readonly min: Triple;
  readonly max: Triple;
  /** Of its octree's cube. */
  readonly corner: Triple;
  readonly side: number;
  /** Of the first page of its index. */
  readonly index: { readonly offset: number; readonly size: number };
};

/** A COPC file's header, as scripts/country/country.py writes it. */
type Described = {
  readonly file: string;
  readonly points: number;
  readonly format: number;
  readonly recordBytes: number;
  readonly scale: Triple;
  readonly offset: Triple;
  readonly min: Triple;
  readonly max: Triple;
  readonly centre: Triple;
  readonly half: number;
  readonly index: readonly [offset: number, size: number];
};
type Header = {
  readonly name: string;
  readonly corner: Triple;
  readonly side: number;
  readonly filesFrom: number;
  readonly top: number;
  readonly folders: readonly string[];
  /** Each file's name, or how it is made from the columns name0, name1… */
  readonly names: string | readonly string[];
  readonly files: number;
  readonly columns: readonly string[];
  readonly overview: Described;
};

/** A country in many files, and one more with some points of each. */
export type Country = Pick<
  Header,
  "name" | "corner" | "side" | "filesFrom" | "top"
> & {
  readonly overview: CopcFile;
  readonly files: FileTable;
};

const unitsOf = (scale: Triple): Triple =>
  scale.map((value) => {
    const units = Math.round(1 / value);
    if (!(Math.abs(units * value - 1) < 1e-9))
      throw new Error(
        "A file's coordinates are not in a whole part of a metre.",
      );
    return units;
  }) as unknown as Triple;

/**
 * A list's bytes. scripts/country/country.py gzips them, because GitHub Pages does not compress a .bin; the first two
 * bytes of gzip are 1f 8b. A list that is not gzipped, as the tests serve, is taken as it is.
 */
export async function listOf(response: Response): Promise<ArrayBuffer> {
  const bytes = await response.arrayBuffer();
  const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return bytes;
  return new Response(
    new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
}

/**
 * The list of a country's files: four bytes with the length of a header in JSON, the header, and a column of whole
 * numbers of four bytes for each thing known of a file, as differences from the file before.
 */
export function countryOf(bytes: ArrayBuffer): Country {
  const length = new DataView(bytes).getUint32(0, true);
  const header = JSON.parse(
    new TextDecoder().decode(new Uint8Array(bytes, 4, length)),
  ) as Header;
  const {
    name,
    corner,
    side,
    filesFrom,
    top,
    folders,
    names,
    files: count,
    columns,
    overview,
  } = header;
  const values = columns.map((_, i) => {
    const deltas = new Int32Array(bytes, 4 + length + i * count * 4, count);
    const column = new Float64Array(count);
    for (let file = 0, value = 0; file < count; file++)
      column[file] = value += deltas[file]!;
    return column;
  });
  const columnNamed = (column: string) => values[columns.indexOf(column)]!;
  const nameNumbers = columns
    .filter((column) => column.startsWith("name"))
    .map(columnNamed);
  const nameOf =
    typeof names === "string"
      ? (file: number) =>
          names.replace(/\{(\d+)\}/g, (_, i: string) =>
            String(nameNumbers[Number(i)]![file]),
          )
      : (file: number) => names[file]!;
  const files = new FileTable(
    Object.fromEntries(columns.map((column, i) => [column, values[i]!])),
    corner,
    folders,
    nameOf,
  );
  return {
    name,
    corner,
    side,
    filesFrom,
    top,
    overview: copcFileOf(overview, folders),
    files,
  };
}

function copcFileOf(
  {
    file,
    points,
    format,
    recordBytes,
    scale,
    offset,
    min,
    max,
    centre,
    half,
    index: [at, size],
  }: Described,
  folders: readonly string[],
): CopcFile {
  return {
    addresses: folders.map((folder) => folder + file),
    points,
    format,
    recordBytes,
    grid: { units: unitsOf(scale), offset },
    min,
    max,
    corner: [centre[0] - half, centre[1] - half, centre[2] - half],
    side: half * 2,
    index: { offset: at, size },
  };
}
