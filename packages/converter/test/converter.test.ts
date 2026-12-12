import { describe, expect, it } from "vitest";
import { PotreeConverter } from "../src/converter.js";

describe("PotreeConverter.convert", () => {
  it("rejects an option that is not valid before checking the browser", async () => {
    const converter = new PotreeConverter({
      wasmUrl: "http://localhost/wasm/",
    });
    await expect(
      converter.convert(new Blob(), { memoryLimitMB: 0 }),
    ).rejects.toMatchObject({
      code: "invalid-option",
      option: "memoryLimitMB",
    });
  });

  it("rejects a source that is not a Blob with a TypeError", async () => {
    await expect(
      new PotreeConverter().convert("cloud.las" as never),
    ).rejects.toThrow(new TypeError("convert takes a File or a Blob."));
  });
});
