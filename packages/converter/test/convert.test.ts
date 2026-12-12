import { describe, expect, it } from "vitest";
import { cloudName } from "../src/worker/convert.js";

describe("cloudName", () => {
  it.each([
    ["Site.LAZ", "Site"],
    ["a.b.las", "a.b"],
    ["survey.laser.las", "survey.laser"],
    ["plain", "plain"],
    [".las", "cloud"],
  ])("names the cloud of %j %j", (fileName, name) => {
    expect(cloudName(fileName)).toBe(name);
  });
});
