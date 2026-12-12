import { describe, expect, it } from "vitest";
import { checkOptions, namedSource } from "../src/convertOptions.js";
import { InvalidOptionError } from "../src/errors.js";

describe("checkOptions", () => {
  it("fills in the defaults when no option is given", () => {
    expect(checkOptions({})).toEqual({
      encoding: "brotli",
      coordinateStep: 0,
      outOfCore: false,
    });
  });

  it("keeps valid values and rounds the memory limit up to a whole MB", () => {
    expect(
      checkOptions({
        encoding: "meshopt",
        coordinateStep: 0.01,
        outOfCore: true,
        wasm: "wasm64",
        memoryLimitMB: 0.5,
      }),
    ).toEqual({
      encoding: "meshopt",
      coordinateStep: 0.01,
      outOfCore: true,
      wasm: "wasm64",
      memoryLimitMB: 1,
    });
  });

  it("keeps the 32-bit WebAssembly module when asked for it", () => {
    expect(checkOptions({ wasm: "wasm32" })).toEqual({
      encoding: "brotli",
      coordinateStep: 0,
      outOfCore: false,
      wasm: "wasm32",
    });
  });

  it("accepts a name, and leaves it out of the checked options", () => {
    expect(checkOptions({ name: "harbour" })).toEqual({
      encoding: "brotli",
      coordinateStep: 0,
      outOfCore: false,
    });
  });

  it.each([
    ["encoding", { encoding: "zstd" }],
    ["coordinateStep", { coordinateStep: -0.01 }],
    ["coordinateStep", { coordinateStep: Infinity }],
    ["coordinateStep", { coordinateStep: NaN }],
    ["coordinateStep", { coordinateStep: "0.01" }],
    ["outOfCore", { outOfCore: "yes" }],
    ["wasm", { wasm: "wasm16" }],
    ["memoryLimitMB", { memoryLimitMB: 0 }],
    ["memoryLimitMB", { memoryLimitMB: -512 }],
    ["memoryLimitMB", { memoryLimitMB: Infinity }],
    ["memoryLimitMB", { memoryLimitMB: "512" }],
    ["name", { name: "" }],
    ["name", { name: 7 }],
  ])(
    "refuses a %s of %j with an InvalidOptionError naming it",
    (option, given) => {
      const check = () => checkOptions(given as never);
      expect(check).toThrow(RangeError);
      expect(check).toThrow(InvalidOptionError);
      expect(check).toThrow(
        expect.objectContaining({ code: "invalid-option", option }),
      );
    },
  );

  it("says which value was refused and what a valid one is", () => {
    expect(() => checkOptions({ memoryLimitMB: 0 })).toThrow(
      "memoryLimitMB has to be a number above 0, not 0.",
    );
  });

  it("lists the encodings there are when given one that is not", () => {
    expect(() => checkOptions({ encoding: "zstd" as never })).toThrow(
      'There is no encoding "zstd": choose brotli, meshopt, none.',
    );
  });
});

describe("namedSource", () => {
  const bytes = new Uint8Array([1, 2, 3]);

  it("returns a File as it is when no name is given", () => {
    const file = new File([bytes], "scan.laz");
    expect(namedSource(file, undefined)).toBe(file);
  });

  it("returns a File as it is when given its own name", () => {
    const file = new File([bytes], "scan.laz");
    expect(namedSource(file, "scan.laz")).toBe(file);
  });

  it('names a Blob "cloud" when no name is given', () => {
    expect(namedSource(new Blob([bytes]), undefined).name).toBe("cloud");
  });

  it("gives a Blob the name given, with the same bytes", async () => {
    const named = namedSource(new Blob([bytes]), "harbour.las");
    expect(named.name).toBe("harbour.las");
    expect(new Uint8Array(await named.arrayBuffer())).toEqual(bytes);
  });

  it("keeps the type of a Blob it names", () => {
    const blob = new Blob([bytes], { type: "application/vnd.laszip" });
    expect(namedSource(blob, "harbour.laz").type).toBe(
      "application/vnd.laszip",
    );
  });

  it("renames a File given another name", () => {
    expect(namedSource(new File([bytes], "a.las"), "b.las").name).toBe("b.las");
  });
});
