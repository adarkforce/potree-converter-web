/** An attribute as potree-core reads it from metadata.json. */
export type Attribute = {
  readonly name: string;
  readonly type: { readonly name: string; readonly size: number };
  readonly numElements: number;
  readonly byteSize: number;
  readonly range: unknown;
};

/** The kinds of numbers, as native/points/src/potree.rs counts them. */
const KINDS = [
  "absent",
  "morton",
  "double",
  "float",
  "int8",
  "uint8",
  "int16",
  "uint16",
  "int32",
  "uint32",
  "int64",
  "uint64",
];
/** The attributes that are drawn, in the order of `Layout.columns`. */
const USED = [
  "position",
  "rgba",
  "intensity",
  "classification",
  "return number",
  "number of returns",
];
/** A compressed node holds these with their bits in turns, in so many bytes a point, whatever the metadata says. */
const WOVEN: Readonly<Record<string, number>> = { position: 16, rgba: 8 };

/** How an intensity becomes a number of 16 bits. */
export type Scale = { readonly from: number; readonly to: number };

/** Where the attributes in use are in a node of a Potree octree. */
export type Layout = {
  /** With Brotli, one attribute after the other. */
  readonly compressed: boolean;
  /** As meshoptimizer's vertex buffers, whose points have a multiple of four bytes: see points.worker.ts. */
  readonly meshopt: boolean;
  readonly coloured: boolean;
  /** Of a point, up to the last attribute in use. Compressed nodes have one attribute after the other. */
  readonly bytes: number;
  /** Of a whole point. */
  readonly allBytes: number;
  /** For each attribute in use its kind, the bytes of a point before it, and its own. */
  readonly columns: readonly (readonly [
    kind: number,
    before: number,
    own: number,
  ])[];
  /** Colours have 16 bits in the whole cloud, or in none of it. */
  readonly wide: boolean;
  readonly intensity: Scale;
};

/** `encoding`: as metadata.json has it. Only this converter makes MESHOPT. */
export function layoutOf(
  attributes: readonly Attribute[],
  encoding: string,
  coloured: boolean,
): Layout {
  const compressed = encoding === "BROTLI";
  const meshopt = encoding === "MESHOPT";
  const ownBytes = ({ name, byteSize }: Attribute) =>
    (compressed ? WOVEN[name] : undefined) ?? byteSize;
  const columns: [number, number, number][] = USED.map(() => [0, 0, 0]);
  let [before, bytes] = [0, 0];
  for (const attribute of attributes) {
    const own = ownBytes(attribute);
    const use = USED.indexOf(attribute.name);
    if (use >= 0 && (attribute.name !== "rgba" || coloured)) {
      columns[use] = [
        compressed && attribute.name in WOVEN
          ? 1
          : Math.max(0, KINDS.indexOf(attribute.type.name)),
        before,
        own,
      ];
      bytes = before + own;
    }
    before += own;
  }
  const named = (name: string) =>
    attributes.find((attribute) => attribute.name === name);
  return {
    compressed,
    meshopt,
    coloured,
    bytes,
    allBytes: meshopt ? Math.ceil(before / 4) * 4 : before,
    columns,
    wide: endsOf(named("rgba"))
      .slice(-3)
      .some((most) => most > 255),
    intensity: scaleOf(named("intensity")),
  };
}

/** Whole numbers of 16 bits stay as they are. Others are spread over those. */
function scaleOf(attribute: Attribute | undefined): Scale {
  const ends = endsOf(attribute);
  if (
    !attribute ||
    attribute.type.name === "uint8" ||
    attribute.type.name === "uint16" ||
    ends.length !== 2 ||
    !ends.every(Number.isFinite)
  )
    return { from: 0, to: 65_535 };
  return { from: ends[0]!, to: Math.max(ends[1]!, ends[0]! + 1e-6) };
}

/** Its `range` in metadata.json as one list: the least of each element, then the most of each. */
function endsOf(attribute: Attribute | undefined): number[] {
  return [attribute?.range].flat(2) as number[];
}
