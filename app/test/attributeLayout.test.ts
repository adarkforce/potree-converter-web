import { describe, expect, it } from "vitest";
import { layoutOf, type Attribute } from "../src/points/attributeLayout.js";

const attribute = (
  name: string,
  type: string,
  byteSize: number,
  range: unknown = [0, 1],
): Attribute => ({
  name,
  type: { name: type, size: 1 },
  numElements: 1,
  byteSize,
  range,
});

/** In the order of the columns: the kind of number each has, with the numbers as potree.rs counts them. */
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

const ATTRIBUTES = [
  attribute("position", "int32", 12),
  attribute("rgba", "uint16", 8),
  attribute("intensity", "uint16", 2),
  attribute("classification", "uint8", 1),
  attribute("gps-time", "double", 8),
  attribute("return number", "uint8", 1),
  attribute("number of returns", "uint8", 1),
  attribute("scan angle", "int16", 2),
];

describe("layoutOf, for the attributes in use", () => {
  const layout = layoutOf(ATTRIBUTES, "DEFAULT", true);

  it("puts each in its column with its kind, the bytes before it and its own", () => {
    expect(layout.columns).toEqual([
      [8, 0, 12],
      [7, 12, 8],
      [7, 20, 2],
      [5, 22, 1],
      [5, 31, 1],
      [5, 32, 1],
    ]);
  });

  it("counts the bytes of a point up to the last attribute in use, and all of them", () => {
    expect([layout.bytes, layout.allBytes]).toEqual([33, 35]);
  });

  it("says that the encoding is neither compressed nor meshopt, and that the colours are there", () => {
    expect([layout.compressed, layout.meshopt, layout.coloured]).toEqual([
      false,
      false,
      true,
    ]);
  });
});

describe("layoutOf, without the colours", () => {
  const layout = layoutOf(ATTRIBUTES, "DEFAULT", false);

  it("leaves the colours' column empty, and counts their bytes before the attributes after them", () => {
    expect(layout.columns).toEqual([
      [8, 0, 12],
      [0, 0, 0],
      [7, 20, 2],
      [5, 22, 1],
      [5, 31, 1],
      [5, 32, 1],
    ]);
  });
});

describe("layoutOf, with attributes missing", () => {
  it("leaves the column of each empty, and the bytes up to the last in use", () => {
    const layout = layoutOf(
      [attribute("position", "int32", 12), attribute("gps-time", "double", 8)],
      "DEFAULT",
      true,
    );
    expect([layout.columns, layout.bytes, layout.allBytes]).toEqual([
      [
        [8, 0, 12],
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
      ],
      12,
      20,
    ]);
  });
});

describe("layoutOf, of a compressed node", () => {
  const layout = layoutOf(
    [
      attribute("position", "int32", 12),
      attribute("rgba", "uint8", 4),
      attribute("intensity", "uint16", 2),
    ],
    "BROTLI",
    true,
  );

  it("takes the position as 16 bytes and the colours as 8, with their bits in turns, whatever the metadata says", () => {
    expect(layout.columns.slice(0, 3)).toEqual([
      [1, 0, 16],
      [1, 16, 8],
      [7, 24, 2],
    ]);
  });

  it("is compressed, and not meshopt", () => {
    expect([layout.compressed, layout.meshopt]).toEqual([true, false]);
  });
});

describe("layoutOf, of a meshopt node", () => {
  const layout = layoutOf(ATTRIBUTES, "MESHOPT", true);

  it("rounds the bytes of a point up to a multiple of 4, and not the bytes up to the last in use", () => {
    expect([layout.bytes, layout.allBytes]).toEqual([33, 36]);
  });

  it("is meshopt, and not compressed", () => {
    expect([layout.compressed, layout.meshopt]).toEqual([false, true]);
  });
});

describe("the kind of number of an attribute", () => {
  it.each(KINDS.map((name, kind) => [name, kind] as const))(
    "is %s for the number %s",
    (name, kind) => {
      const { columns } = layoutOf(
        [attribute("classification", name, 1)],
        "DEFAULT",
        true,
      );
      expect(columns[3]![0]).toBe(kind);
    },
  );

  it("is 0 for a kind that is not known", () => {
    const { columns } = layoutOf(
      [attribute("classification", "float128", 16)],
      "DEFAULT",
      true,
    );
    expect(columns[3]![0]).toBe(0);
  });
});

describe("whether the colours have 16 bits", () => {
  const wide = (range: unknown) =>
    layoutOf([attribute("rgba", "uint16", 8, range)], "DEFAULT", true).wide;

  it("is so when the most of the last three of the range is above 255", () => {
    expect(wide([0, 0, 0, 0, 255, 255, 255, 65_535])).toBe(true);
  });

  it("is not so when none of the last three is above 255", () => {
    expect(wide([0, 0, 0, 0, 255, 255, 255, 255])).toBe(false);
  });

  it("is not so when only the 4th of the range is above 255", () => {
    expect(wide([0, 0, 0, 1000, 255, 255, 255, 255])).toBe(false);
  });

  it("is not so when only the first is above 255", () => {
    expect(wide([1000, 0, 0, 0, 255, 255, 255, 255])).toBe(false);
  });

  it("is not so when the range is nested, as metadata.json has it, and 255 at most", () => {
    expect(
      wide([
        [0, 0, 0, 0],
        [255, 255, 255, 255],
      ]),
    ).toBe(false);
  });

  it("is so when the nested range holds 65535", () => {
    expect(
      wide([
        [0, 0, 0, 0],
        [65_535, 65_535, 65_535, 65_535],
      ]),
    ).toBe(true);
  });

  it("is not so when there is no rgba attribute", () => {
    expect(layoutOf([], "DEFAULT", true).wide).toBe(false);
  });
});

describe("how an intensity becomes a number of 16 bits", () => {
  const scale = (type: string, range: unknown) =>
    layoutOf([attribute("intensity", type, 4, range)], "DEFAULT", true)
      .intensity;
  const WHOLE = { from: 0, to: 65_535 };

  it("is left whole when there is no intensity", () => {
    expect(layoutOf([], "DEFAULT", true).intensity).toEqual(WHOLE);
  });

  it.each(["uint8", "uint16"])(
    "is left as it is for %s, whatever its range",
    (type) => {
      expect(scale(type, [0, 1000])).toEqual(WHOLE);
    },
  );

  it("is spread over the range of a float", () => {
    expect(scale("float", [2, 10])).toEqual({ from: 2, to: 10 });
  });

  it("is spread from the first to the last of a range that has only a place for each", () => {
    expect(scale("float", [[2], [10]])).toEqual({ from: 2, to: 10 });
  });

  it("is spread over a part that is not empty when the range is one number", () => {
    expect(scale("float", [5, 5])).toEqual({ from: 5, to: 5.000001 });
  });

  it("is left whole when the range has 3 numbers", () => {
    expect(scale("float", [1, 2, 3])).toEqual(WHOLE);
  });

  it("is left whole when the range has a number that is not finite", () => {
    expect(scale("float", [0, Infinity])).toEqual(WHOLE);
  });
});
