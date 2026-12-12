import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  classificationColours,
  describeClass,
  paletteOf,
  ELEVATION_STOPS,
  INTENSITY_STOPS,
  RETURN_COLOURS,
  gradientOf,
  toCss,
} from "../src/viewer/appearance/colours.js";
import { GRADIENT_STEPS } from "../src/viewer/gpu/shaders.js";

describe("the elevation palette of WebGPU", () => {
  const palette = paletteOf(ELEVATION_STOPS);

  it.each(gradientOf(ELEVATION_STOPS))(
    "has at %s the colour of WebGL's gradient there, each channel within 2 of 255",
    (at, colour) => {
      const word = palette[Math.round(at * 1023)]!;
      const stored = [word & 255, (word >>> 8) & 255, (word >>> 16) & 255];
      const hex = (colour as THREE.Color).getHex();
      const shown = [hex >> 16, (hex >> 8) & 255, hex & 255];
      stored.forEach((value, channel) =>
        expect(Math.abs(value - shown[channel]!)).toBeLessThan(3),
      );
    },
  );
});

describe("gradientOf", () => {
  it("holds each stop of the intensity gradient with its position and its colour", () => {
    expect(
      gradientOf(INTENSITY_STOPS).map(([at, colour]) => [at, colour.getHex()]),
    ).toEqual([
      [0, 0x1c1d20],
      [0.3, 0x8b8c90],
      [1, 0xffffff],
    ]);
  });

  it("gives the same array for the same stops, since potree-core makes a texture for each array", () => {
    expect(gradientOf(ELEVATION_STOPS)).toBe(gradientOf(ELEVATION_STOPS));
  });
});

describe("toCss", () => {
  it("writes the stops as a gradient to the right, with the positions as percentages", () => {
    expect(toCss(INTENSITY_STOPS)).toBe(
      "linear-gradient(to right, #1c1d20 0%, #8b8c90 30%, #ffffff 100%)",
    );
  });
});

describe("describeClass", () => {
  it("names a class of the specification by its number and its name, with its own colour", () => {
    expect(describeClass(2)).toEqual({ name: "2 Ground", hex: "#a8744a" });
  });

  it("names a class a producer defines by its number alone, with the colour its number gives", () => {
    expect(describeClass(8)).toEqual({ name: "8", hex: "#5fa8a0" });
  });

  it("gives the same colour to class 20 as to class 8, six numbers apart", () => {
    expect(describeClass(20)).toEqual({ name: "20", hex: "#5fa8a0" });
  });
});

describe("describeClass, for the classes of the LAS 1.4 specification", () => {
  it.each([
    [0, "0 Never classified"],
    [1, "1 Unclassified"],
    [2, "2 Ground"],
    [3, "3 Low vegetation"],
    [4, "4 Medium vegetation"],
    [5, "5 High vegetation"],
    [6, "6 Building"],
    [7, "7 Low noise"],
    [9, "9 Water"],
    [10, "10 Rail"],
    [11, "11 Road surface"],
    [13, "13 Wire, guard"],
    [14, "14 Wire, conductor"],
    [15, "15 Transmission tower"],
    [16, "16 Wire connector"],
    [17, "17 Bridge deck"],
    [18, "18 High noise"],
  ])("calls class %s %j", (value, name) => {
    expect(describeClass(value).name).toBe(name);
  });
});

describe("classificationColours", () => {
  const colours = classificationColours();

  it("paints a class that is not given with a grey", () => {
    expect(colours.DEFAULT.toArray()).toEqual([0.5, 0.5, 0.5, 1]);
  });

  it("paints ground with its colour, as red, green and blue out of 255", () => {
    expect(colours["2"]!.toArray()).toEqual([
      168 / 255,
      116 / 255,
      74 / 255,
      1,
    ]);
  });

  it("paints each of the 256 classes", () => {
    expect(Object.keys(colours).length).toBe(257);
  });
});

describe("paletteOf, apart from the elevation", () => {
  const palette = paletteOf(INTENSITY_STOPS);
  const classes = GRADIENT_STEPS;
  const returns = GRADIENT_STEPS + 256;

  it("holds the gradient, the 256 classes and the 4 kinds of return, one after the other", () => {
    expect(palette.length).toBe(GRADIENT_STEPS + 256 + 4);
  });

  it("opens the gradient with its first colour and ends it with its last, as 0xaabbggrr", () => {
    expect([palette[0], palette[GRADIENT_STEPS - 1]]).toEqual([
      0xff201d1c, 0xffffffff,
    ]);
  });

  it("runs the gradient through its middle stop: step 307 of 1023 is at 0.3, as 0xaabbggrr", () => {
    expect(palette[307]).toBe(0xff908c8b);
  });

  it("holds ground, class 2, with its colour as 0xaabbggrr", () => {
    expect(palette[classes + 2]).toBe(0xff4a74a8);
  });

  it("holds a class a producer defines, 8, with the colour its number gives", () => {
    expect(palette[classes + 8]).toBe(0xffa0a85f);
  });

  it("holds the kinds of return with the colours that potree-core paints them", () => {
    expect(Array.from(palette.slice(returns))).toEqual([
      0xff00ffff, 0xff0000ff, 0xff00ff00, 0xffff0000,
    ]);
  });

  it("gives the same array for the same stops", () => {
    expect(paletteOf(INTENSITY_STOPS)).toBe(palette);
  });
});

describe("RETURN_COLOURS", () => {
  it("names the four kinds of return", () => {
    expect(RETURN_COLOURS.map(({ name }) => name)).toEqual([
      "Only return",
      "First of several",
      "In between",
      "Last of several",
    ]);
  });
});
