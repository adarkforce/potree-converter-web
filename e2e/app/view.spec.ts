import { lasFromPoints, makeLas } from "../harness/las.js";
import { expect, test } from "./app.js";

const ACCENT = [0xff, 0xb0, 0x20];

/** A square of `side` metres of points in one colour, `steps` by `steps`. */
function plate(
  x: number,
  y: number,
  z: number,
  side: number,
  colour: readonly number[],
  steps = 60,
): number[][] {
  return Array.from({ length: steps * steps }, (_, i) => [
    x + ((i % steps) / (steps - 1) - 0.5) * side,
    y + (Math.floor(i / steps) / (steps - 1) - 0.5) * side,
    z,
    ...colour,
  ]);
}

test("the scan's own colours are shown as they are stored", async ({ app }) => {
  await app.open(
    "orange.las",
    lasFromPoints(plate(0, 0, 0, 50, [230, 120, 40])),
  );
  await app.settled();
  await app.page.locator("#eye-dome-lighting").uncheck();
  await app.page.locator("[data-view=top]").click();
  await app.page.locator("#point-size").fill("3");
  await app.settled();
  const { mean } = await app.picture();
  [230, 120, 40].forEach((value, channel) =>
    expect(Math.abs(mean[channel]! - value)).toBeLessThan(4),
  );
  // With reversed depth the points go through the eye-dome lighting pass at weight 0: it must give them unchanged.
  const box = (await app.canvas.boundingBox())!;
  expect(
    await app.coloursAt([
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    ]),
  ).toEqual([[230, 120, 40]]);
});

test("dark colours of 16 bits are dark", async ({ app }) => {
  // Of 65,535. Red alone would look like a colour of 8 bits.
  await app.open(
    "dark.las",
    lasFromPoints(
      plate(
        0,
        0,
        0,
        50,
        [200, 30_000, 30_000].map((value) => value / 257),
      ),
    ),
  );
  await app.settled();
  await app.page.locator("#eye-dome-lighting").uncheck();
  await app.page.locator("[data-view=top]").click();
  await app.page.locator("#point-size").fill("3");
  await app.settled();
  const { mean } = await app.picture();
  [1, 117, 117].forEach((value, channel) =>
    expect(Math.abs(mean[channel]! - value)).toBeLessThan(4),
  );
});

test("ground that is scanned evenly is drawn evenly, wherever the octree has more levels", async ({
  app,
}) => {
  // A field of 100 by 100 m. The dense ball in its corner makes the octree split the ground around it too.
  const side = 150;
  const field = Array.from({ length: side * side }, (_, i) => [
    ((i % side) * 100) / (side - 1),
    (Math.floor(i / side) * 100) / (side - 1),
    0,
    200,
    200,
    200,
  ]);
  const ball = Array.from({ length: 30_000 }, (_, i) => {
    const [turn, height] = [i * 2.399963, 1 - (2 * i) / 29_999];
    const around = Math.sqrt(1 - height * height);
    return [
      5 + around * Math.cos(turn),
      5 + around * Math.sin(turn),
      1 + height,
      60,
      90,
      60,
    ];
  });
  await app.open("field.las", lasFromPoints([...field, ...ball]));
  await app.settled();
  await app.page.locator("#eye-dome-lighting").uncheck();
  await app.page.locator("[data-view=top]").click();
  await app.page.locator("#point-size").fill("0.5");
  await app.settled();
  const box = (await app.canvas.boundingBox())!;
  const metre = (box.height * 0.9) / 100;
  /** The share of the ground that is covered, in a square of 10 m around a place. */
  const covered = async (x: number, y: number) => {
    const patch = Array.from({ length: 3600 }, (_, i) => ({
      x: box.x + box.width / 2 + (x - 55 + (i % 60) / 6) * metre,
      y: box.y + box.height / 2 - (y - 55 + Math.floor(i / 60) / 6) * metre,
    }));
    return (
      (await app.coloursAt(patch)).filter(([red]) => red! > 100).length /
      patch.length
    );
  };
  const whole = await covered(80, 80);
  expect(whole).toBeGreaterThan(0.3);
  expect(whole).toBeLessThan(0.9);
  // 0.12 at most, and 0.67 when the points are sized by the level of their node alone.
  for (const [x, y] of [
    [19, 7],
    [19, 19],
    [37, 12],
  ] as const)
    expect(Math.abs((await covered(x, y)) - whole)).toBeLessThan(0.2);
});

test("each colour mode gives another picture, with its legend", async ({
  app,
}) => {
  await app.open("mixed.laz", app.fixture("format7.laz"));
  await app.settled();
  const modes = await app.page
    .locator("#colour option")
    .evaluateAll((options) =>
      options.map((option) => (option as HTMLOptionElement).value),
    );
  expect(modes).toEqual([
    "rgb",
    "elevation",
    "intensity",
    "classification",
    "returns",
  ]);
  const pictures = new Set<string>();
  const legends: Record<string, string> = {};
  for (const mode of modes) {
    await app.page.locator("#colour").selectOption(mode);
    await app.settled();
    const { mean, covered } = await app.picture();
    expect(covered).toBeGreaterThan(0.005);
    pictures.add(mean.map(Math.round).join());
    legends[mode] = (await app.page.locator("#legend").innerText()).trim();
  }
  expect(pictures.size).toBe(modes.length);
  // The ranges are those of the fixture's points; classification lists all 256 classes.
  expect(legends).toEqual({
    rgb: "",
    elevation: "100.1\n111.8",
    intensity: "876\n64709",
    classification: expect.stringMatching(
      /^0 Never classified\n1 Unclassified\n2 Ground\n/,
    ),
    returns: "Only return\nFirst of several\nIn between\nLast of several",
  });
});

test("orbiting, zooming and flying move the camera, and the picture then rests", async ({
  app,
  browserName,
}) => {
  await app.open("yard.las", makeLas({ points: 100_000 }));
  await app.settled();
  const box = (await app.canvas.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const seen = [(await app.picture()).bytes];
  const act = async (action: () => Promise<void>) => {
    await action();
    await app.settled();
    const { bytes, covered } = await app.picture();
    expect(covered).toBeGreaterThan(0.02);
    expect(seen.some((earlier) => earlier.equals(bytes))).toBe(false);
    seen.push(bytes);
  };
  const { mouse, keyboard } = app.page;
  await act(async () => {
    await mouse.move(x, y);
    await mouse.down();
    await mouse.move(x + 150, y + 40, { steps: 5 });
    await mouse.up();
  });
  await act(() => mouse.wheel(0, -400));
  await act(async () => {
    await keyboard.down("d");
    await app.page.waitForTimeout(200);
    await keyboard.up("d");
  });
  await act(async () => {
    await keyboard.down("ArrowLeft");
    await app.page.waitForTimeout(200);
    await keyboard.up("ArrowLeft");
  });
  await act(() => mouse.dblclick(x - 300, y));
  await app.page.locator("[data-view=start]").click();
  await app.settled();
  // Open: in WebKit on GitHub's Linux machines, which draw with Mesa's llvmpipe, the first picture came back in one run of
  // two (6 December 2026). On a Mac, and in Chrome, it always does.
  if (!(browserName === "webkit" && process.platform === "linux"))
    expect((await app.picture()).bytes.equals(seen[0]!)).toBe(true);

  const frames = await app.page.evaluate(async () => {
    let count = 0;
    const { requestAnimationFrame } = window;
    window.requestAnimationFrame = (callback) => {
      count++;
      return requestAnimationFrame.call(window, callback);
    };
    await new Promise((resolve) => setTimeout(resolve, 500));
    return count;
  });
  expect(frames).toBe(0);
});

test("turning the view while another cloud opens keeps that cloud in the middle", async ({
  app,
}) => {
  const ball = (radius: number, colour: readonly number[]) =>
    lasFromPoints(
      Array.from({ length: 8000 }, (_, i) => {
        const [turn, height] = [i * 2.399963, 1 - (2 * i) / 7999];
        const around = Math.sqrt(1 - height * height);
        return [
          radius * around * Math.cos(turn),
          radius * around * Math.sin(turn),
          radius * height,
          ...colour,
        ];
      }),
    );
  await app.open("small.las", ball(1, [0, 255, 0]));
  await app.settled();
  await app.page.keyboard.down("ArrowLeft");
  await app.open("large.las", ball(500, [255, 0, 0]));
  await expect(app.page.locator(".cloud[aria-current]")).toContainText("large");
  await app.page.waitForTimeout(700);
  await app.page.keyboard.up("ArrowLeft");
  await app.settled();
  const box = (await app.canvas.boundingBox())!;
  const { red, covered } = await app.picture();
  expect(covered).toBeGreaterThan(0.1);
  expect(Math.abs(red.x - (box.x + box.width / 2))).toBeLessThan(
    box.width * 0.05,
  );
  expect(Math.abs(red.y - (box.y + box.height / 2))).toBeLessThan(
    box.height * 0.05,
  );
});

test("a mark shows the point that the view turns around", async ({ app }) => {
  await app.open("yard.las", makeLas({ points: 100_000 }));
  await app.settled();
  const box = (await app.canvas.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const hasMark = async () => {
    const around = Array.from({ length: 81 }, (_, i) => ({
      x: at.x + (i % 9) - 4,
      y: at.y + Math.floor(i / 9) - 4,
    }));
    return (await app.coloursAt(around)).some(
      ([red, green, blue]) =>
        red! > 220 && Math.abs(green! - 170) < 25 && blue! < 70,
    );
  };
  expect(await hasMark()).toBe(false);
  await app.page.mouse.move(at.x, at.y);
  await app.page.mouse.down();
  await app.page.mouse.move(at.x + 12, at.y);
  await app.page.mouse.move(at.x, at.y);
  await app.page.waitForTimeout(300);
  expect(await hasMark()).toBe(true);
  await app.page.mouse.up();
});

test("the distance between two points, at map coordinates", async ({ app }) => {
  // Two plates with their centres 100 m apart.
  await app.open(
    "plates.las",
    lasFromPoints([
      ...plate(-50, 0, 0, 2, [255, 80, 80]),
      ...plate(50, 0, 0, 2, [80, 255, 80]),
    ]),
  );
  await app.settled();
  await app.page.locator("[data-view=top]").click();
  await app.settled();
  await app.page.getByRole("button", { name: "Measure" }).click();
  const { red, green } = await app.picture();
  for (const { x, y } of [red, green]) await app.page.mouse.click(x, y);
  const label = app.page.locator(".measure-label");
  await expect(label).toBeVisible();
  const [distance, across, height] = (await label.innerText())
    .match(/[\d.]+/g)!
    .map(Number);
  expect(distance).toBeGreaterThan(99.5);
  expect(distance).toBeLessThan(100.5);
  expect(across).toBe(distance);
  expect(height).toBe(0);
  // With eye-dome lighting, which draws the cloud over everything in its scene.
  await expect(app.page.locator("#eye-dome-lighting")).toBeChecked();
  const drawn = [
    red,
    green,
    { x: (red.x + green.x) / 2, y: (red.y + green.y) / 2 },
  ];
  for (const colour of await app.coloursAt(drawn))
    expect(colour).toEqual(ACCENT);
  await app.page.keyboard.press("Escape");
  await expect(label).toBeHidden();
});

test("a picked point has the source's own coordinates, even in a node 60 km wide", async ({
  app,
}) => {
  // In a node this wide the steps that points are drawn with are 3 cm: a measure needs the file's numbers.
  // 69 m between points, 1 px on screen here: with WebGPU no node is drawn whose points are closer than
  // 0.6 px (gpuDrawing.ts), so with 60 by 60 only a quarter would be, and the source point nearest to the
  // ray could be one that is not drawn, a third of a pixel nearer than the one drawn.
  const offset = [500000, 4500000, 100];
  const points = [
    ...plate(-30_000.0123, 7.0456, 3.0789, 2_000, [255, 80, 80], 30),
    ...plate(30_000.0321, -5.0654, 1.0987, 2_000, [80, 255, 80], 30),
  ];
  const source = points.map((point) =>
    [0, 1, 2].map(
      (axis) => Math.round(point[axis]! / 0.001) * 0.001 + offset[axis]!,
    ),
  );
  await app.open("wide.las", lasFromPoints(points, offset));
  await app.settled();
  await app.page.locator("[data-view=top]").click();
  await app.page.locator("#point-size").fill("4");
  await app.settled();
  await expect(app.page.locator("#points-shown")).toHaveText(/^1,800 points/);
  const { red, green } = await app.picture();
  // The middle of a plate is between four points: the click goes to the pixel of the one nearest to it.
  const picked = await app.page.evaluate(
    async ({ places, source }) => {
      type Matrix = { readonly elements: readonly number[] };
      type Viewer = {
        readonly shown: {
          readonly open: { readonly origin: { toArray(): number[] } };
        };
        readonly camera: {
          readonly matrixWorld: Matrix;
          readonly matrixWorldInverse: Matrix;
          readonly projectionMatrix: Matrix;
          readonly projectionMatrixInverse: Matrix;
        };
        pick(x: number, y: number): Promise<{ toArray(): number[] } | null>;
      };
      const { viewer } = window as unknown as { viewer: Viewer };
      const { camera } = viewer;
      const origin = viewer.shown.open.origin.toArray();
      const { left, top, width, height } = document
        .querySelector("#viewer canvas:not(.gpu)")!
        .getBoundingClientRect();
      const apply = (
        { elements: m }: Matrix,
        [x, y, z]: readonly number[],
        w: number,
      ) => {
        const out = [0, 1, 2, 3].map(
          (row) =>
            m[row]! * x! +
            m[4 + row]! * y! +
            m[8 + row]! * z! +
            m[12 + row]! * w,
        );
        return w === 1
          ? out.slice(0, 3).map((value) => value / out[3]!)
          : out.slice(0, 3);
      };
      // The ray through a pixel, from the page's camera, in the file's coordinates.
      const from = apply(camera.matrixWorld, [0, 0, 0], 1).map(
        (value, axis) => value + origin[axis]!,
      );
      const rayAt = ({ x, y }: { x: number; y: number }) => {
        const direction = apply(
          camera.matrixWorld,
          apply(
            camera.projectionMatrixInverse,
            [((x - left) / width) * 2 - 1, 1 - ((y - top) / height) * 2, 0.5],
            1,
          ),
          0,
        );
        const length = Math.hypot(...direction);
        return direction.map((value) => value / length);
      };
      // As both ways of picking measure it: the angle between the ray and the point, seen from the camera.
      const offRay = (direction: number[], place: number[]) => {
        const to = place.map((value, axis) => value - from[axis]!);
        const depth = to.reduce(
          (sum, value, axis) => sum + value * direction[axis]!,
          0,
        );
        return (
          Math.hypot(
            ...to.map((value, axis) => value - depth * direction[axis]!),
          ) / depth
        );
      };
      const nearestTo = (direction: number[]) =>
        [...source].sort((a, b) => offRay(direction, a) - offRay(direction, b));
      const pixelOf = (place: number[]) => {
        const [x, y] = apply(
          camera.projectionMatrix,
          apply(
            camera.matrixWorldInverse,
            place.map((value, axis) => value - origin[axis]!),
            1,
          ),
          1,
        );
        return {
          x: left + ((x! + 1) / 2) * width,
          y: top + ((1 - y!) / 2) * height,
        };
      };
      // The angle of one pixel at the middle of the picture.
      const pixel = 2 / (height * camera.projectionMatrix.elements[5]!);
      return Promise.all(
        places.map(async (place) => {
          const click = pixelOf(nearestTo(rayAt(place))[0]!);
          const direction = rayAt(click);
          const [nearest, next] = nearestTo(direction);
          const point = await viewer.pick(click.x, click.y);
          return {
            nearest: nearest!,
            apart:
              (offRay(direction, next!) - offRay(direction, nearest!)) / pixel,
            point:
              point?.toArray().map((value, axis) => value + origin[axis]!) ??
              null,
          };
        }),
      );
    },
    { places: [red, green], source },
  );
  for (const { nearest, apart, point } of picked) {
    expect(apart).toBeGreaterThan(0.5);
    expect(point).not.toBeNull();
    expect(
      Math.hypot(...nearest.map((value, axis) => value - point![axis]!)),
    ).toBeLessThan(1e-6);
  }
});

for (const lit of [true, false]) {
  test(`a surface 5 km away hides one 1 m behind it, with something 1 m from the camera, eye-dome lighting ${lit ? "on" : "off"}`, async ({
    app,
    webgl,
  }) => {
    test.skip(
      !webgl,
      "WebGPU compares distances in 32-bit floats; this is about WebGL's depth buffer",
    );
    // The near plane follows the nearest point: 0.2 m here, and a 24-bit depth buffer has steps of 7 m at 5 km.
    // Where two depths are one, the point drawn last shows, and the converter puts the higher one after the lower one
    // in a node: so the camera looks up from below, at a far plate above the near one.
    const offset = [500000, 4500000, 100];
    const [red, green] = [
      [255, 80, 80],
      [80, 255, 80],
    ];
    const points = [
      ...plate(0, 0, 0, 600, red),
      ...plate(5.08, 5.08, 1, 600, green),
      ...plate(0.5, 0, -4_999, 0.05, red),
      [290, 290, -5_010, ...red],
    ];
    await app.open("deep.las", lasFromPoints(points, offset));
    await app.settled();
    if (!lit) await app.page.locator("#eye-dome-lighting").uncheck();
    await app.page.evaluate((at) => {
      type Point = {
        x: number;
        y: number;
        z: number;
        set(x: number, y: number, z: number): void;
      };
      type Viewer = {
        camera: { position: Point };
        controls: { target: Point; update(): void };
        loop: { wake(): void };
        shown: { placeChosen: boolean; open: { origin: Point } };
      };
      const { viewer } = window as unknown as { viewer: Viewer };
      const { origin } = viewer.shown.open;
      viewer.shown.placeChosen = true;
      viewer.camera.position.set(
        at[0]! - origin.x,
        at[1]! - origin.y,
        at[2]! - 5_000 - origin.z,
      );
      viewer.controls.target.set(
        at[0]! - origin.x,
        at[1]! + 1 - origin.y,
        at[2]! - origin.z,
      );
      viewer.controls.update();
      viewer.loop.wake();
    }, offset);
    await app.settled();
    const { mean } = await app.picture();
    // Only the near plate, red: its green is a third of its red.
    expect(mean[1]! / mean[0]!).toBeLessThan(0.4);
  });
}

test("a click finds the points that are drawn, whichever of the two ways draws them", async ({
  app,
  webgl,
}) => {
  test.skip(webgl, "this test goes through both");
  const answers = async () => {
    await app.settled();
    return app.page.evaluate(async () => {
      type Viewer = {
        readonly gpu: unknown;
        readonly camera: { readonly position: { toArray(): number[] } };
        pick(x: number, y: number): Promise<{ toArray(): number[] } | null>;
      };
      const { viewer } = window as unknown as { viewer: Viewer };
      const { left, top, width, height } = document
        .querySelector("#viewer canvas:not(.gpu)")!
        .getBoundingClientRect();
      const found: (number[] | null)[] = [];
      for (let y = 0.1; y < 0.95; y += 0.1)
        for (let x = 0.1; x < 0.95; x += 0.1)
          found.push(
            (
              await viewer.pick(left + x * width, top + y * height)
            )?.toArray() ?? null,
          );
      return {
        found,
        onGpu: viewer.gpu !== null,
        camera: viewer.camera.position.toArray(),
      };
    });
  };
  // Few points in a wide place: their discs are far larger than what a click forgives.
  await app.open("sparse.las", makeLas({ points: 3_000 }));
  const gpu = await answers();
  test.skip(!gpu.onGpu, "there is no GPU here");
  await app.page.goto("/?renderer=webgl");
  await app.clouds.locator("button").first().click();
  const processor = await answers();
  expect(processor.onGpu).toBe(false);
  gpu.camera.forEach((value, axis) =>
    expect(value).toBeCloseTo(processor.camera[axis]!, 3),
  );
  const same = gpu.found.filter((place, i) => {
    const other = processor.found[i]!;
    return place && other
      ? Math.hypot(...place.map((value, axis) => value - other[axis]!)) < 0.01
      : place === other;
  }).length;
  expect(gpu.found.filter(Boolean).length).toBeGreaterThan(20);
  expect(same).toBeGreaterThanOrEqual(gpu.found.length * 0.95);
});

test("the point budget limits what is drawn", async ({ app }) => {
  test.skip(
    !!process.env.CI,
    "GitHub's machines have no GPU and take minutes to draw this many points",
  );
  await app.open("dense.las", makeLas({ points: 800_000 }));
  await app.settled();
  const shown = async () =>
    Number(
      (await app.page.locator("#points-shown").innerText()).replace(/\D/g, ""),
    );
  await app.page.locator("#point-budget").fill("0.5");
  await app.settled();
  expect(await shown()).toBeLessThanOrEqual(500_000);
  const few = await shown();
  await app.page.locator("#point-budget").fill("5");
  await app.settled();
  expect(await shown()).toBeGreaterThan(few);
});

test("a stored cloud fills in fast, and only the points on screen are counted", async ({
  app,
}) => {
  test.skip(
    !!process.env.CI,
    "GitHub's machines have no GPU: each frame takes as long as many here",
  );
  await app.page.goto("/?sample=manhattan");
  await app.settled();
  await app.page.addInitScript(() => {
    const frames: string[] = [];
    Object.assign(window, { frames });
    const note = () => {
      const shown = document.querySelector("#points-shown[data-loading]");
      if (shown) frames.push(shown.textContent);
      requestAnimationFrame(note);
    };
    requestAnimationFrame(note);
  });
  await app.page.reload();
  await app.settled();
  const whole = await app.page.locator("#points-shown").innerText();
  const frames = await app.page.evaluate(
    () => (window as unknown as { frames: string[] }).frames,
  );
  // The view needs almost 600 nodes. Two in each frame would take 5 seconds.
  expect(frames.length).toBeGreaterThan(0);
  expect(frames.length).toBeLessThan(180);
  expect(frames.filter((text) => text === whole).length).toBeLessThan(10);
});
