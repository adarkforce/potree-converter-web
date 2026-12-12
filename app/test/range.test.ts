import { afterEach, describe, expect, it, vi } from "vitest";
import { isRefusal, partOf, WrongContent } from "../src/net/range.js";

/** A 206 answer that sends `pieces`, then, if `hangs`, nothing more until it is aborted. */
function answer(
  pieces: readonly Uint8Array[],
  hangs = false,
  signal?: AbortSignal,
): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(piece);
      if (!hangs) controller.close();
      else
        signal?.addEventListener("abort", () =>
          controller.error(signal.reason),
        );
    },
  });
  return new Response(body, { status: 206 });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("partOf", () => {
  it("joins the pieces of a body into the bytes asked for, and says when each comes", async () => {
    const progress = vi.fn();
    const bytes = await partOf(
      answer([new Uint8Array([1, 2]), new Uint8Array([3])]),
      3,
      progress,
    );
    expect([...new Uint8Array(bytes)]).toEqual([1, 2, 3]);
    expect(progress).toHaveBeenCalledTimes(2);
  });

  it.each([
    { size: 4, followed: false },
    { size: 2, followed: false },
    { size: 4, followed: true },
    { size: 2, followed: true },
  ])(
    "refuses a body of $size bytes for 3 asked, whether its pieces are followed or not ($followed)",
    async ({ size, followed }) => {
      await expect(
        partOf(
          answer([new Uint8Array(size)]),
          3,
          followed ? () => {} : undefined,
        ),
      ).rejects.toBeInstanceOf(WrongContent);
    },
  );

  it("leaves the body to the browser when nobody follows its pieces", async () => {
    const response = answer([new Uint8Array([1, 2]), new Uint8Array([3])]);
    const whole = vi.spyOn(response, "arrayBuffer");
    expect([...new Uint8Array(await partOf(response, 3))]).toEqual([1, 2, 3]);
    expect(whole).toHaveBeenCalledOnce();
  });

  it.each([401, 403, 404, 410, 499])(
    "refuses an answer of %i as the server's fault with this part, not as a passing failure",
    async (status) => {
      const error = await partOf(new Response("x", { status }), 3).catch(
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(WrongContent);
      expect((error as Error).message).toBe(`The answer is ${status}.`);
    },
  );

  it.each([408, 429, 500, 503])(
    "fails an answer of %i as a passing failure, which is not the fault of this part",
    async (status) => {
      const error = await partOf(new Response("x", { status }), 3).catch(
        (thrown: unknown) => thrown,
      );
      expect((error as Error).constructor).toBe(Error);
      expect((error as Error).message).toBe(`The answer is ${status}.`);
    },
  );

  it("says how many bytes were too many when its pieces are followed", async () => {
    await expect(
      partOf(answer([new Uint8Array(4)]), 3, () => {}),
    ).rejects.toThrow("More than 3 bytes came.");
  });
});

describe("isRefusal", () => {
  it.each([
    [401, true],
    [403, true],
    [404, true],
    [410, true],
    [200, false],
    [408, false],
    [429, false],
    [500, false],
  ])("says of an answer of %i that a refusal is %s", (status, refusal) => {
    expect(isRefusal(status)).toBe(refusal);
  });
});
