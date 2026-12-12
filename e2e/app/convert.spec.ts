import { makeLas } from "../harness/las.js";
import { expect, test } from "./app.js";

test("the first visit offers the samples", async ({ app }) => {
  await expect(app.page.locator(".sample")).toHaveCount(8);
  for (const image of await app.page.locator(".sample img").all()) {
    expect(
      await image.evaluate((element: HTMLImageElement) =>
        element.decode().then(() => element.naturalWidth),
      ),
    ).toBe(480);
  }
  await expect(app.page.locator("#display")).toBeHidden();
  await expect(app.page.locator("#clouds-section")).toBeHidden();
});

for (const width of [1280, 390]) {
  test(`the page fills the window, ${width} pixels wide, whatever an extension adds to it`, async ({
    app,
  }) => {
    await app.page.setViewportSize({ width, height: 800 });
    await app.page.evaluate(() => {
      for (const place of ["prepend", "append"] as const) {
        const stray = document.createElement("div");
        stray.style.cssText = "width: 300px; height: 64px";
        document.body[place](stray);
      }
    });
    const [side, main] = [
      (await app.page.locator("aside").boundingBox())!,
      (await app.page.locator("main").boundingBox())!,
    ];
    expect(Math.min(side.y, main.y)).toBe(0);
    expect(Math.max(side.y + side.height, main.y + main.height)).toBe(800);
    expect(Math.max(side.x + side.width, main.x + main.width)).toBe(width);
    expect(width > 760 ? side.height : side.width).toBe(
      width > 760 ? 800 : width,
    );
  });
}

test("a chosen file is converted and shown", async ({ app }) => {
  await app.open("yard.las", makeLas({ points: 200_000 }));
  await app.settled();
  await expect(app.clouds).toHaveCount(1);
  await expect(app.clouds.first()).toContainText("yard");
  await expect(app.clouds.first()).toContainText("200,000 points");
  await expect(app.clouds.first()).toContainText(/Converted in [\d.]+ s/);
  await expect(app.jobs).toHaveCount(0);
  expect((await app.picture()).covered).toBeGreaterThan(0.2);
});

test("a dropped file is converted and shown", async ({ app }) => {
  const las = Buffer.from(makeLas({ points: 20_000 })).toString("base64");
  await app.page.evaluate((data) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(
        [Uint8Array.from(atob(data), (character) => character.charCodeAt(0))],
        "dropped.las",
      ),
    );
    document.body.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
      }),
    );
  }, las);
  await app.settled();
  await expect(app.clouds.first()).toContainText("dropped");
});

test("several files at once: the first is shown, all are kept", async ({
  app,
}) => {
  await app.page.setInputFiles(
    "#file",
    [1, 2, 3].map((seed) => ({
      name: `scan-${seed}.las`,
      mimeType: "",
      buffer: Buffer.from(makeLas({ points: 20_000, seed })),
    })),
  );
  await expect(app.clouds).toHaveCount(3);
  await app.settled();
  await expect(app.page.locator(".cloud[aria-current]")).toContainText(
    "scan-1",
  );
});

test("a link opens a sample, and a second visit finds it converted", async ({
  app,
}) => {
  await app.page.goto("/?sample=autzen");
  await app.settled();
  await expect(app.page.locator("#points-shown")).toHaveText(
    "110,000 points shown",
  );
  await app.page.route("**/samples/*.las", (route) => route.abort());
  await app.page.reload();
  await app.settled();
  await expect(app.clouds.first()).not.toContainText("Converted in");
});

test("a sample converted by an older version is converted again", async ({
  app,
}) => {
  await app.page.goto("/?sample=autzen");
  await app.settled();
  const made = await app.makeOlder();
  await app.page.reload();
  await app.settled();
  await expect(app.clouds).toHaveCount(1);
  await expect(app.clouds.first()).toContainText("Converted in");
  expect(await app.makeOlder()).toBe(made);
  // Better an older one than none.
  app.page.removeAllListeners("console");
  await app.page.route("**/samples/*.las", (route) => route.abort());
  await app.page.reload();
  await app.settled();
  await expect(app.jobs).toHaveCount(1);
});

test("the page stays responsive while it converts, and the tab shows how far it is", async ({
  app,
}) => {
  await app.page.evaluate(() => {
    const seen = { longestTask: 0, titles: [] as string[] };
    Object.assign(window, { seen });
    const converting = () => document.querySelector("#jobs > li") !== null;
    if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
      new PerformanceObserver((list) => {
        for (const task of list.getEntries())
          if (converting())
            seen.longestTask = Math.max(seen.longestTask, task.duration);
      }).observe({ type: "longtask" });
    } else {
      // Firefox and Safari have no long tasks: the longest a timer of the page waits measures the same.
      let last = performance.now();
      const beat = () => {
        const now = performance.now();
        if (converting())
          seen.longestTask = Math.max(seen.longestTask, now - last);
        last = now;
        setTimeout(beat, 0);
      };
      setTimeout(beat, 0);
    }
    new MutationObserver(() => seen.titles.push(document.title)).observe(
      document.querySelector("title")!,
      { childList: true },
    );
  });
  await app.page.locator("[data-sample=manhattan]").click();
  await expect(app.page.locator("html.cloud-open")).toBeVisible({
    timeout: 60_000,
  });
  const { longestTask, titles } = await app.page.evaluate(
    () =>
      (window as unknown as { seen: { longestTask: number; titles: string[] } })
        .seen,
  );
  expect(longestTask).toBeLessThan(150);
  expect(titles).toContainEqual(expect.stringMatching(/^\d+% Manhattan/));
  await expect(app.page).toHaveTitle("potree-converter-web");
});

test("a cloud can be reopened after a reload, and deleted", async ({ app }) => {
  await app.open("kept.las", makeLas({ points: 20_000 }));
  await app.settled();
  await app.page.reload();
  await app.clouds.first().getByRole("button", { name: /kept/ }).click();
  await app.settled();
  app.page.once("dialog", (dialog) => dialog.accept());
  await app.page.getByRole("button", { name: "Delete" }).click();
  await expect(app.page.locator("#gallery")).toBeVisible();
  await expect(app.page.locator("#clouds-section")).toBeHidden();
  await app.page.reload();
  await expect(app.page.locator("#clouds-section")).toBeHidden();
});

test("a file that cannot be read says why, and the next one works", async ({
  app,
}) => {
  await app.open(
    "notes.las",
    Buffer.from("These are my notes, not a point cloud.".repeat(20)),
  );
  await expect(app.jobs.getByRole("alert")).toHaveText(
    "This is not a LAS or LAZ file.",
  );
  await app.jobs.getByRole("button", { name: "Close" }).click();
  await expect(app.jobs).toHaveCount(0);
  await app.open("good.laz", app.fixture("format7.laz"));
  await app.settled();
});

test("a conversion can be cancelled", async ({ app }) => {
  await app.open("large.las", makeLas({ points: 1_000_000 }));
  await expect(app.jobs.locator("span")).toHaveText(
    /^(Reading|Sorting|Building)/,
  );
  await app.jobs.getByRole("button", { name: "Cancel" }).click();
  await expect(app.jobs).toHaveCount(0);
  await app.open("small.las", makeLas({ points: 1000 }));
  await app.settled();
  await expect(app.clouds).toHaveCount(1);
});

test("the octree is saved into a folder, or as downloads where folders cannot be chosen", async ({
  app,
  browserName,
}) => {
  await app.open("site plan.las", makeLas({ points: 20_000 }));
  await app.settled();
  const savedSizes = () =>
    app.page.evaluate(async () => {
      try {
        const chosen = await (
          await navigator.storage.getDirectory()
        ).getDirectoryHandle("chosen");
        const folder = await chosen.getDirectoryHandle("site plan");
        const sizes: Record<string, number> = {};
        for await (const [name, handle] of folder.entries())
          sizes[name] = (await (handle as FileSystemFileHandle).getFile()).size;
        return sizes;
      } catch {
        return {};
      }
    });
  // Firefox has no folders to choose, so its people always get the downloads. Writing into the test's stand-in for one,
  // Firefox warns that it "reordered microtasks" (measured on 6 December 2026): a path that does not exist there.
  let saved: Record<string, number> | null = null;
  if (browserName !== "firefox") {
    await app.page.evaluate(() => {
      Object.assign(window, {
        showDirectoryPicker: async () =>
          (await navigator.storage.getDirectory()).getDirectoryHandle(
            "chosen",
            { create: true },
          ),
      });
    });
    await app.page.getByRole("button", { name: "Save the octree" }).click();
    await expect
      .poll(async () => Object.keys(await savedSizes()).sort())
      .toEqual(["hierarchy.bin", "metadata.json", "octree.bin"]);
    await expect(
      app.page.getByRole("button", { name: "Save the octree" }),
    ).toBeEnabled();
    saved = await savedSizes();
  }

  await app.page.evaluate(() =>
    Object.assign(window, { showDirectoryPicker: undefined }),
  );
  const downloads: Record<string, number> = {};
  app.page.on("download", async (download) => {
    const chunks = await (await download.createReadStream()).toArray();
    downloads[download.suggestedFilename()] = Buffer.concat(chunks).length;
  });
  await app.page.getByRole("button", { name: "Save the octree" }).click();
  if (saved) await expect.poll(() => downloads).toEqual(saved);
  else {
    await expect
      .poll(() => Object.keys(downloads).sort())
      .toEqual(["hierarchy.bin", "metadata.json", "octree.bin"]);
    expect(Math.min(...Object.values(downloads))).toBeGreaterThan(0);
  }
});

test("a page that cannot run the converter says so, and still offers the countries", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, "crossOriginIsolated", { value: false }),
  );
  await page.goto("/");
  await expect(page.locator("#message")).toContainText("cross-origin isolated");
  // A country is an octree on a server: nothing in it needs the converter.
  await expect(page.locator("[data-country]").first()).toBeVisible();
  await expect(page.locator("[data-sample]").first()).toBeHidden();
  await expect(page.locator("label[for=file]")).toBeHidden();
  await expect(page.locator("#file")).toBeDisabled();
});

test("a file can be chosen only once the converter has said that it can run here", async ({
  page,
}) => {
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/nested-probe.js", async (route) => {
    await answered;
    await route.continue();
  });
  await page.goto("/");
  await expect(page.locator("[data-country]").first()).toBeVisible();
  await expect(page.locator("#file")).toBeDisabled();
  await expect(page.locator("#link-form button")).toBeDisabled();
  answer();
  await expect(page.locator("#file")).toBeEnabled();
  await expect(page.locator("#link-form button")).toBeEnabled();
});

test("a page that cannot draw says so", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await page.goto("/");
  await expect(page.locator("#message")).toContainText("WebGL 2");
  await expect(page.locator("#gallery")).toBeHidden();
});

test("cancelling a file that waits for its turn takes it off the list at once", async ({
  app,
}) => {
  await app.page.setInputFiles(
    "#file",
    [1, 2].map((seed) => ({
      name: `scan-${seed}.las`,
      mimeType: "",
      buffer: Buffer.from(makeLas({ points: 300_000, seed })),
    })),
  );
  await app.jobs
    .filter({ hasText: "scan-2" })
    .getByRole("button", { name: "Cancel" })
    .click();
  await expect(app.jobs).toHaveCount(1, { timeout: 500 });
  await app.settled();
  await expect(app.clouds).toHaveCount(1);
});

test("a cloud deleted in another tab: this one says so and stops", async ({
  page,
}) => {
  // Too little memory to have the whole cloud in it.
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, "deviceMemory", {
      get: () => 1,
    }),
  );
  await page.goto("/?sample=manhattan");
  await expect(page.locator("#points-shown")).toHaveText(/^[1-9]/, {
    timeout: 60_000,
  });
  const other = await page.context().newPage();
  await other.goto("/");
  other.once("dialog", (dialog) => dialog.accept());
  await other.locator("#clouds .cloud").click();
  await other.getByRole("button", { name: "Delete" }).click();
  await expect(other.locator("#clouds > li")).toHaveCount(0);
  await page.bringToFront();
  // Closer, which needs nodes that are gone. A page that was still loading has already noticed, and has no cloud to zoom.
  const zoom = async () => {
    await page.locator("#viewer canvas:not(.gpu)").hover({ timeout: 2_000 });
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -300);
  };
  await zoom().catch(() => {});
  await expect(page.locator("#message")).toContainText(
    "deleted in another tab",
  );
  await expect(page.locator("#gallery")).toBeVisible();
  await expect(page.locator("#clouds > li")).toHaveCount(0);
});
