import { afterEach, describe, expect, it, vi } from "vitest";
import { InOrder } from "../src/viewer/picking/inOrder.js";

afterEach(() => vi.useRealTimers());

describe("clicks whose exact points come late", () => {
  /** Three clicks, the first answered only when the test says so, and what the cursor was told. */
  const threeClicks = () => {
    vi.useFakeTimers();
    const slow: boolean[] = [];
    const used: string[] = [];
    const order = new InOrder((value) => slow.push(value), 300);
    let answerFirst: (value: string) => void = () => {};
    const first = new Promise<string>((resolve) => {
      answerFirst = resolve;
    });
    const all = Promise.all(
      [first, Promise.resolve("B"), Promise.resolve("C")].map((answer) =>
        order.add(answer, (value) => used.push(value!)),
      ),
    );
    return { slow, used, answerFirst, all };
  };

  it("are used in the order they were made, not in the order their answers came", async () => {
    const { used, answerFirst, all } = threeClicks();
    await vi.advanceTimersByTimeAsync(1000);
    expect(used).toEqual([]);
    answerFirst("A");
    await all;
    expect(used).toEqual(["A", "B", "C"]);
  });

  it("make the cursor say it is slow while one waits longer than 300 ms, and not once all are used", async () => {
    const { slow, answerFirst, all } = threeClicks();
    await vi.advanceTimersByTimeAsync(1000);
    expect(slow).toEqual([true, true, true]);
    answerFirst("A");
    await all;
    expect(slow.at(-1)).toBe(false);
  });

  it("leave the cursor alone when the answer comes at once", async () => {
    const slow: boolean[] = [];
    await new InOrder((value) => slow.push(value), 300).add(
      Promise.resolve(1),
      () => {},
    );
    expect(slow).toEqual([false]);
  });

  it("stop waiting for the slow mark once the answer has come", async () => {
    vi.useFakeTimers();
    const slow: boolean[] = [];
    await new InOrder((value) => slow.push(value), 300).add(
      Promise.resolve(1),
      () => {},
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(slow).toEqual([false]);
  });

  it("keep the cursor slow-marked until the last of them is used", async () => {
    vi.useFakeTimers();
    const slow: boolean[] = [];
    const order = new InOrder((value) => slow.push(value), 300);
    let answerSecond: (value: string) => void = () => {};
    const second = new Promise<string>((resolve) => {
      answerSecond = resolve;
    });
    const firstDone = order.add(Promise.resolve("A"), () => {});
    const secondDone = order.add(second, () => {});
    await firstDone;
    expect(slow).toEqual([]);
    answerSecond("B");
    await secondDone;
    expect(slow).toEqual([false]);
  });

  it("are used with null when their answer fails", async () => {
    const used: (string | null)[] = [];
    await new InOrder(() => {}, 300).add(
      Promise.reject<string>(new Error("no point found")),
      (value) => used.push(value),
    );
    expect(used).toEqual([null]);
  });
});
