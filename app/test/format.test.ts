import { describe, expect, it } from "vitest";
import {
  formatBytes,
  formatDuration,
  formatPoints,
  formatValue,
  withoutExtension,
} from "../src/ui/format.js";

describe("formatPoints", () => {
  it.each([
    [1, "1 point"],
    [2401811, "2,401,811 points"],
  ])("writes %s as %s", (points, text) => {
    expect(formatPoints(points)).toBe(text);
  });
});

describe("formatBytes", () => {
  it.each([
    [12, "1 kB"],
    [3_742_038, "3.7 MB"],
    [13_468_935, "13 MB"],
    [2.5e9, "2.5 GB"],
    [1e9, "1.0 GB"],
    [1e6, "1.0 MB"],
    [1e7, "10 MB"],
  ])("writes %s as %s", (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});

describe("formatDuration", () => {
  it.each([
    [1940, "1.9 s"],
    [59_400, "59.4 s"],
    [60_000, "1 min 0 s"],
    [119_700, "2 min 0 s"],
    [125_000, "2 min 5 s"],
  ])("writes %s ms as %s", (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });
});

describe("formatValue", () => {
  it.each([
    [9.4, 130, "9"],
    [1.25, 5, "1.3"],
    [0.123, 1, "0.12"],
    [4.4, 20, "4"],
    [1.25, 2, "1.3"],
    [1.254, 1.9, "1.25"],
    [-0.4, 5, "-0.4"],
    [-0.004, 1, "0.00"],
    [-0.2, 30, "0"],
  ])("writes %s in a range of %s as %s", (value, range, text) => {
    expect(formatValue(value, range)).toBe(text);
  });
});

describe("withoutExtension", () => {
  it.each([
    ["a.LAS", "a"],
    ["b.laz", "b"],
    ["c", "c"],
    ["d.las.txt", "d.las.txt"],
  ])("makes %s %s", (name, text) => {
    expect(withoutExtension(name)).toBe(text);
  });
});
