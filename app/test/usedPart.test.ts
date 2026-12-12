import { describe, expect, it } from "vitest";
import { UsedPart, UsedParts } from "../src/country/usedPart.js";

describe("UsedPart", () => {
  it("asks for 0.8 of a node before anything is known, more than the layers in use needed in the files measured", () => {
    expect(new UsedPart().partFor()).toBeCloseTo(0.8);
  });

  it("asks for a little more than the largest part the last nodes needed", () => {
    const used = new UsedPart();
    used.note(0.76);
    used.note(0.6);
    expect(used.partFor()).toBeCloseTo(0.79);
  });

  it("forgets a large part once 17 smaller ones have come after it", () => {
    const used = new UsedPart();
    used.note(0.76);
    for (let i = 0; i < 17; i++) used.note(0.6);
    expect(used.partFor()).toBeCloseTo(0.63);
  });
});

describe("UsedPart, with parts that cannot be one", () => {
  it.each([0, -0.5, 1.5])(
    "goes on asking for 0.8 of a node after a part of %f was noted",
    (part) => {
      const used = new UsedPart();
      used.note(part);
      expect(used.partFor()).toBeCloseTo(0.8);
    },
  );

  it("asks for the whole node after a whole one was noted", () => {
    const used = new UsedPart();
    used.note(1);
    expect(used.partFor()).toBe(1);
  });
});

describe("UsedParts", () => {
  const SURVEY = "https://one.test/nl/a.copc.laz";

  it("gives the files of one survey the same part", () => {
    const parts = new UsedParts();
    const a = parts.of({}, [SURVEY], 6, 48);
    expect(parts.of({}, ["https://one.test/nl/b.copc.laz"], 6, 48)).toBe(a);
  });

  it("gives a mirror of a survey the survey's part", () => {
    const parts = new UsedParts();
    const a = parts.of({}, [SURVEY, "https://two.test/x/nl/a.copc.laz"], 6, 48);
    expect(parts.of({}, [SURVEY], 6, 48)).toBe(a);
  });

  it("gives points of another size in the same survey a part of their own", () => {
    const parts = new UsedParts();
    const a = parts.of({}, [SURVEY], 6, 48);
    expect(
      parts.of({}, ["https://one.test/nl/overview.copc.laz"], 6, 40),
    ).not.toBe(a);
  });

  it("gives another survey a part of its own", () => {
    const parts = new UsedParts();
    const a = parts.of({}, [SURVEY], 6, 48);
    expect(parts.of({}, ["https://one.test/be/c.copc.laz"], 6, 48)).not.toBe(a);
  });

  it("finds a survey's part by its number, so that a node given up still tells what it needed", () => {
    const parts = new UsedParts();
    const a = parts.of({}, [SURVEY], 6, 48);
    const b = parts.of({}, ["https://one.test/be/a.copc.laz"], 6, 48);
    expect(parts.at(a.survey)).toBe(a);
    expect(parts.at(b.survey)).toBe(b);
  });

  it("gives a file the part it was given first, whatever addresses it is asked for with later", () => {
    const parts = new UsedParts();
    const file = {};
    const a = parts.of(file, [SURVEY], 6, 48);
    expect(parts.of(file, ["https://one.test/be/c.copc.laz"], 6, 48)).toBe(a);
  });

  it("gives a folder whose name begins as another's a part of its own", () => {
    const parts = new UsedParts();
    const a = parts.of({}, ["https://one.test/nl/a.copc.laz"], 6, 48);
    expect(parts.of({}, ["https://one.test/nx/a.copc.laz"], 6, 48)).not.toBe(a);
  });

  it("numbers the surveys from 0, and finds none before one is given", () => {
    const parts = new UsedParts();
    expect(parts.at(0)).toBeUndefined();
    const first = parts.of({}, [SURVEY], 6, 48);
    const second = parts.of({}, ["https://one.test/be/a.copc.laz"], 6, 48);
    expect([first.survey, second.survey]).toEqual([0, 1]);
  });
});
