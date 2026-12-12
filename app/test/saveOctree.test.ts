import { describe, expect, it } from "vitest";
import { folderName } from "../src/saveOctree.js";

describe("the folder an octree is saved in", () => {
  it("is named after the file without its extension", () => {
    expect(folderName("city.laz")).toBe("city");
  });

  it("keeps the dots and spaces inside a name", () => {
    expect(folderName("my scan.v2.laz")).toBe("my scan.v2");
  });

  it("leaves out the dots and spaces that end a name, which browsers refuse", () => {
    expect(folderName("a. .las")).toBe("a");
  });

  it.each([".las", "..las"])(
    "is named cloud for %s, whose name is only dots and an extension, which browsers refuse",
    (source) => {
      expect(folderName(source)).toBe("cloud");
    },
  );
});
