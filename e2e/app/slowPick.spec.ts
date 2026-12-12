import { makeLas } from "../harness/las.js";
import { type App, expect, test } from "./app.js";

type Vector = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  toArray(): number[];
};
type Viewer = {
  readonly camera: { readonly position: Vector; readonly quaternion: Vector };
  readonly overlay: { readonly children: readonly { readonly type: string }[] };
  ask(x: number, y: number): Promise<Vector | null>;
  pick(x: number, y: number): Promise<Vector | null>;
  measure: { clear(): void };
};
type Window = { readonly viewer: Viewer; pickTakes: number };

test.beforeEach(async ({ app }) => {
  await app.open("yard.las", makeLas({ points: 100_000 }));
  await app.settled();
  // As on a GPU that is busy: what is under the cursor is known later.
  await app.page.evaluate(() => {
    const w = window as unknown as Window;
    const { viewer } = w;
    const ask = viewer.ask.bind(viewer);
    w.pickTakes = 0;
    viewer.ask = async (x, y) => {
      const answer = await ask(x, y);
      await new Promise((resolve) => setTimeout(resolve, w.pickTakes));
      return answer;
    };
  });
});

const takes = (app: App, milliseconds: number) =>
  app.page.evaluate((value) => {
    (window as unknown as Window).pickTakes = value;
  }, milliseconds);
const under = (app: App, x: number, y: number) =>
  app.page.evaluate(
    async ([atX, atY]) =>
      (await (window as unknown as Window).viewer.pick(atX, atY))?.toArray() ??
      null,
    [x, y] as const,
  );
const stand = (app: App) =>
  app.page.evaluate(() => {
    const { position, quaternion } = (window as unknown as Window).viewer
      .camera;
    return { position: position.toArray(), rotation: quaternion.toArray() };
  });
const apart = (a: readonly number[], b: readonly number[]) =>
  Math.hypot(...a.map((value, i) => value - b[i]!));

async function middleOf(app: App): Promise<readonly [number, number]> {
  const { x, y, width, height } = (await app.canvas.boundingBox())!;
  return [x + width / 2, y + height / 2];
}

for (const milliseconds of [0, 100, 1000]) {
  test(`a quick pan moves the cloud with the hand, when the point under it is known after ${milliseconds} ms`, async ({
    app,
    browserName,
  }) => {
    // Open: in Firefox and WebKit on GitHub's Linux machines, which draw with Mesa's llvmpipe, the point ends 1.86 away
    // (6 December 2026, at 0 and 100 ms). Chrome there, with SwiftShader, and both on a Mac, hold.
    test.fixme(
      browserName !== "chromium" &&
        process.platform === "linux" &&
        milliseconds < 150,
      "With llvmpipe the hand slips by 1.86.",
    );
    const [x, y] = await middleOf(app);
    const held = (await under(app, x, y))!;
    expect(held).not.toBeNull();
    await takes(app, milliseconds);
    const { mouse } = app.page;
    await mouse.move(x, y);
    await mouse.down({ button: "right" });
    await mouse.move(x + 60, y + 20, { steps: 3 });
    await mouse.up({ button: "right" });
    await app.page.waitForTimeout(400);
    await app.settled();
    await takes(app, 0);
    // With an answer that is too late it moves as far as at the depth of before: nearly the same here.
    const now = await under(app, x + 60, y + 20);
    expect(now).not.toBeNull();
    expect(apart(now!, held)).toBeLessThan(milliseconds > 150 ? 8 : 1.5);
  });
}

test("a quick turn is not lost", async ({ app }) => {
  const [x, y] = await middleOf(app);
  const before = await stand(app);
  await takes(app, 100);
  const { mouse } = app.page;
  await mouse.move(x, y);
  await mouse.down();
  await mouse.move(x + 80, y, { steps: 2 });
  await mouse.up();
  await app.page.waitForTimeout(300);
  await app.settled();
  expect(apart((await stand(app)).rotation, before.rotation)).toBeGreaterThan(
    0.1,
  );
});

test("turns of the wheel that come while the depth is not known count too", async ({
  app,
}) => {
  const [x, y] = await middleOf(app);
  const zoomed = async (milliseconds: number) => {
    await app.page.locator("[data-view=start]").click();
    await app.settled();
    const before = await stand(app);
    await takes(app, milliseconds);
    await app.page.mouse.move(x, y);
    for (let i = 0; i < 4; i++) await app.page.mouse.wheel(0, -120);
    await app.page.waitForTimeout(400);
    await app.settled();
    await takes(app, 0);
    return apart((await stand(app)).position, before.position);
  };
  const atOnce = await zoomed(0);
  expect(atOnce).toBeGreaterThan(1);
  expect(Math.abs((await zoomed(100)) - atOnce)).toBeLessThan(atOnce * 0.2);
});

test("a double click does not take over from a hand that has moved the view since", async ({
  app,
}) => {
  const [x, y] = await middleOf(app);
  await takes(app, 600);
  await app.page.mouse.dblclick(x + 100, y);
  await app.page.mouse.down();
  await app.page.mouse.move(x + 140, y, { steps: 2 });
  await app.page.mouse.up();
  await app.page.waitForTimeout(300);
  const turned = await stand(app);
  await app.page.waitForTimeout(1200);
  expect(apart((await stand(app)).position, turned.position)).toBeLessThan(
    0.05,
  );
});

test("a measurement that has been cleared gets no mark afterwards", async ({
  app,
}) => {
  const [x, y] = await middleOf(app);
  const marks = () =>
    app.page.evaluate(
      () =>
        (window as unknown as Window).viewer.overlay.children.filter(
          ({ type }) => type === "Group",
        ).length,
    );
  await app.page.getByRole("button", { name: "Measure" }).click();
  await app.page.mouse.click(x, y);
  await expect.poll(marks).toBe(1);
  await app.page.keyboard.press("Escape");
  await takes(app, 500);
  await app.page.mouse.click(x, y);
  await app.page.keyboard.press("Escape");
  await app.page.waitForTimeout(900);
  expect(await marks()).toBe(0);
});
