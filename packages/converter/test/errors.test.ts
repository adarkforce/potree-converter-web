import { describe, expect, it } from "vitest";
import {
  ConverterError,
  errorFor,
  InvalidOptionError,
  UnsupportedFileError,
} from "../src/errors.js";

describe("errorFor", () => {
  it("rebuilds an UnsupportedFileError from a code of the file", () => {
    const error = errorFor("file-rejected", "The converter refused it.");
    expect(error).toBeInstanceOf(UnsupportedFileError);
    expect(error).toMatchObject({
      name: "UnsupportedFileError",
      code: "file-rejected",
      message: "The converter refused it.",
    });
  });

  it("rebuilds a plain ConverterError from a code that is not the file's", () => {
    const error = errorFor("not-enough-storage", "Too little room.");
    expect(error).toBeInstanceOf(ConverterError);
    expect(error).not.toBeInstanceOf(UnsupportedFileError);
    expect(error).toMatchObject({
      name: "ConverterError",
      code: "not-enough-storage",
      message: "Too little room.",
    });
  });
});

describe("InvalidOptionError", () => {
  it("names itself, its code and the option it refuses", () => {
    const error = new InvalidOptionError("wasm", "No such module.");
    expect({
      name: error.name,
      code: error.code,
      option: error.option,
      message: error.message,
    }).toEqual({
      name: "InvalidOptionError",
      code: "invalid-option",
      option: "wasm",
      message: "No such module.",
    });
  });
});
