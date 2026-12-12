import { afterEach, describe, expect, it, vi } from "vitest";
import { missingFeature } from "../src/support.js";

describe("missingFeature", () => {
  afterEach(() => vi.unstubAllGlobals());

  const secureAndIsolated = () => {
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("crossOriginIsolated", true);
  };

  it("names an insecure page", () => {
    vi.stubGlobal("isSecureContext", false);
    expect(missingFeature()).toEqual({
      ok: false,
      code: "insecure-context",
      reason: "The converter needs a secure page (https or localhost).",
    });
  });

  it("names a page that is not cross-origin isolated", () => {
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("crossOriginIsolated", false);
    expect(missingFeature()).toEqual({
      ok: false,
      code: "not-cross-origin-isolated",
      reason:
        "This page is not cross-origin isolated, so the converter's threads cannot share memory. Serve it with the COOP and COEP headers.",
    });
  });

  it("names a browser without the origin private file system", () => {
    secureAndIsolated();
    vi.stubGlobal("navigator", {});
    expect(missingFeature()).toEqual({
      ok: false,
      code: "no-file-storage",
      reason:
        "This browser has no private file storage (OPFS), where the converter keeps the octree.",
    });
  });

  it("names a browser without Web Locks as one without file storage", () => {
    secureAndIsolated();
    vi.stubGlobal("navigator", { storage: { getDirectory: () => {} } });
    expect(missingFeature()).toMatchObject({ code: "no-file-storage" });
  });

  it("names a browser with Web Locks but without the origin private file system", () => {
    secureAndIsolated();
    vi.stubGlobal("navigator", { locks: {} });
    expect(missingFeature()).toMatchObject({ code: "no-file-storage" });
  });

  it("finds nothing missing where every feature is there", () => {
    secureAndIsolated();
    vi.stubGlobal("navigator", {
      storage: { getDirectory: () => {} },
      locks: {},
    });
    expect(missingFeature()).toBeNull();
  });
});
