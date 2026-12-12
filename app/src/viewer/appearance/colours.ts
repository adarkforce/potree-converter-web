import { Color, Vector4 } from "three";
import { PointColorType } from "potree-core";
import { GRADIENT_STEPS } from "../gpu/shaders.js";

export type ColourMode =
  "rgb" | "elevation" | "intensity" | "classification" | "returns";

export const COLOUR_TYPE: Readonly<Record<ColourMode, PointColorType>> = {
  rgb: PointColorType.RGB,
  elevation: PointColorType.ELEVATION,
  intensity: PointColorType.INTENSITY_GRADIENT,
  classification: PointColorType.CLASSIFICATION,
  returns: PointColorType.RETURN_NUMBER,
};

type Stops = readonly (readonly [position: number, hex: string])[];

/** potree-core makes a texture each time it is given another array: these two are kept. */
const gradients = new Map<Stops, [number, Color][]>();

export const ELEVATION_STOPS: Stops = [
  [0, "#2b3a67"],
  [0.18, "#2f6f8f"],
  [0.36, "#4aa58a"],
  [0.55, "#b9cf78"],
  [0.75, "#f0b45b"],
  [0.9, "#e2703a"],
  [1, "#f6e3cf"],
];
export const INTENSITY_STOPS: Stops = [
  [0, "#1c1d20"],
  [0.3, "#8b8c90"],
  [1, "#ffffff"],
];

export function gradientOf(stops: Stops): [number, Color][] {
  const known = gradients.get(stops);
  if (known) return known;
  const gradient = stops.map(([position, hex]): [number, Color] => [
    position,
    new Color(hex),
  ]);
  gradients.set(stops, gradient);
  return gradient;
}

export function toCss(stops: Stops): string {
  return `linear-gradient(to right, ${stops.map(([position, hex]) => `${hex} ${position * 100}%`).join(", ")})`;
}

const palettes = new Map<Stops, Uint32Array<ArrayBuffer>>();

/** For the GPU's shaders, as 0xaabbggrr: the gradient in so many steps, the classes, and the kinds of return. */
export function paletteOf(stops: Stops): Uint32Array<ArrayBuffer> {
  const known = palettes.get(stops);
  if (known) return known;
  const gradient = Array.from({ length: GRADIENT_STEPS }, (_, i) => {
    const at = i / (GRADIENT_STEPS - 1);
    const above = Math.max(
      1,
      stops.findIndex(([position]) => position >= at),
    );
    const [[low, from], [high, to]] = [stops[above - 1]!, stops[above]!];
    const part = (at - low) / (high - low);
    return [0, 1, 2].reduce(
      (word, channel) =>
        word |
        (Math.round(
          channelOf(from, channel) * (1 - part) + channelOf(to, channel) * part,
        ) <<
          (channel * 8)),
      0,
    );
  });
  const others = [
    ...Array.from({ length: 256 }, (_, value) => describeClass(value).hex),
    ...RETURN_COLOURS.map(({ hex }) => hex),
  ];
  const words = [
    ...gradient,
    ...others.map((hex) =>
      [0, 1, 2].reduce(
        (word, channel) => word | (channelOf(hex, channel) << (channel * 8)),
        0,
      ),
    ),
  ];
  const palette = Uint32Array.from(words, (word) => (word | 0xff000000) >>> 0);
  palettes.set(stops, palette);
  return palette;
}

const channelOf = (hex: string, channel: number) =>
  Number.parseInt(hex.slice(1 + channel * 2, 3 + channel * 2), 16);

type Class = { readonly name: string; readonly hex: string };

/** The classes of the LAS 1.4 specification that scans use, with colours that tell them apart. */
const CLASSES: Readonly<Record<number, Class>> = {
  0: { name: "Never classified", hex: "#8a8d93" },
  1: { name: "Unclassified", hex: "#b4b7bd" },
  2: { name: "Ground", hex: "#a8744a" },
  3: { name: "Low vegetation", hex: "#b5d96b" },
  4: { name: "Medium vegetation", hex: "#6fbf4b" },
  5: { name: "High vegetation", hex: "#2e8b42" },
  6: { name: "Building", hex: "#f08a4b" },
  7: { name: "Low noise", hex: "#e0409a" },
  9: { name: "Water", hex: "#3f8ee0" },
  10: { name: "Rail", hex: "#c9a0e8" },
  11: { name: "Road surface", hex: "#6b7280" },
  13: { name: "Wire, guard", hex: "#f5e663" },
  14: { name: "Wire, conductor", hex: "#f2c230" },
  15: { name: "Transmission tower", hex: "#d94f4f" },
  16: { name: "Wire connector", hex: "#c98f1d" },
  17: { name: "Bridge deck", hex: "#53c7c0" },
  18: { name: "High noise", hex: "#ff66c4" },
};

/** For the classes a producer defines itself: distinct enough, and always the same for the same number. */
const OTHER_HEX = [
  "#7d6bd1",
  "#d17b9e",
  "#5fa8a0",
  "#c2b04a",
  "#9a6b4f",
  "#86a3d6",
];

export function describeClass(value: number): Class {
  const known = CLASSES[value];
  if (known) return { name: `${value} ${known.name}`, hex: known.hex };
  return { name: `${value}`, hex: OTHER_HEX[value % OTHER_HEX.length]! };
}

export function classificationColours(): {
  [value: string]: Vector4;
  DEFAULT: Vector4;
} {
  const colours: { [value: string]: Vector4; DEFAULT: Vector4 } = {
    DEFAULT: new Vector4(0.5, 0.5, 0.5, 1),
  };
  for (let value = 0; value < 256; value++) {
    const hex = Number.parseInt(describeClass(value).hex.slice(1), 16);
    colours[value] = new Vector4(
      (hex >> 16) / 255,
      ((hex >> 8) & 255) / 255,
      (hex & 255) / 255,
      1,
    );
  }
  return colours;
}

/** What potree-core's shader paints each kind of return with. */
export const RETURN_COLOURS: readonly Class[] = [
  { name: "Only return", hex: "#ffff00" },
  { name: "First of several", hex: "#ff0000" },
  { name: "In between", hex: "#00ff00" },
  { name: "Last of several", hex: "#0000ff" },
];
