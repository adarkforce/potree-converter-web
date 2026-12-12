import { readFileSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { EXPECTED, WEBKIT_CANCELLED } from "./expected.mjs";
import { test as base } from "./renderer.js";

/** The app on its first visit. Fails the test on any error or warning in the console. */
export const test = base.extend<{ app: App }>({
  app: async ({ page }, use) => {
    const problems: string[] = [];
    // Playwright's WebKit can cut such a message at its first colon: name "Cannot load blob", message "ttp://…". So the whole text is tested too.
    page.on("pageerror", (error) => {
      if (
        ![error.message, String(error)].some((text) =>
          WEBKIT_CANCELLED.test(text),
        )
      )
        problems.push(String(error));
    });
    page.on("console", (message) => {
      if (
        ["error", "warning"].includes(message.type()) &&
        !EXPECTED.some((known) => known.test(message.text()))
      )
        problems.push(message.text());
    });
    await page.goto("/");
    await expect(page.locator("#file")).toBeEnabled();
    await use(new App(page));
    expect(problems).toEqual([]);
  },
});
export { expect };

export class App {
  readonly canvas: Locator;
  readonly clouds: Locator;
  readonly jobs: Locator;

  constructor(readonly page: Page) {
    this.canvas = page.locator("#viewer canvas:not(.gpu)");
    this.clouds = page.locator("#clouds > li");
    this.jobs = page.locator("#jobs > li");
  }

  async open(name: string, las: ArrayBuffer | Buffer): Promise<void> {
    await expect(this.page.locator("#file")).toBeEnabled();
    await this.page.setInputFiles("#file", {
      name,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(las as Buffer),
    });
  }

  /** Makes the one stored cloud look as if another version had converted it, and returns which one had. */
  makeOlder(): Promise<string> {
    return this.page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const catalog = await (
        await root.getDirectoryHandle("potree-converter-web")
      ).getDirectoryHandle("catalog");
      let made = "";
      for await (const entry of (
        catalog as unknown as { values(): AsyncIterable<FileSystemFileHandle> }
      ).values()) {
        const written = JSON.parse(await (await entry.getFile()).text()) as {
          converter: string;
        };
        made = written.converter;
        const writable = await entry.createWritable();
        await writable.write(
          JSON.stringify({ ...written, converter: "older" }),
        );
        await writable.close();
      }
      return made;
    });
  }

  fixture(name: string): Buffer {
    return readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
  }

  /** Waits until a cloud is on screen with every node this view needs. */
  async settled(): Promise<void> {
    const shown = this.page.locator("#points-shown:not([data-loading])");
    await expect(shown).toHaveText(/^[1-9][\d,]* points? shown$/, {
      timeout: process.env.CI ? 180_000 : 60_000,
    });
    await this.page.waitForTimeout(600); // the camera's moves and the last frames
    await expect(shown).toHaveText(/shown$/);
  }

  /** The colours of the page at these places. */
  async coloursAt(
    places: readonly { readonly x: number; readonly y: number }[],
  ): Promise<readonly (readonly number[])[]> {
    const bytes = await this.page.screenshot();
    return this.page.evaluate(
      async ([url, wanted]) => {
        const image = Object.assign(new Image(), { src: url });
        await image.decode();
        const context = new OffscreenCanvas(
          image.width,
          image.height,
        ).getContext("2d", { willReadFrequently: true })!;
        context.drawImage(image, 0, 0);
        return wanted.map(({ x, y }) =>
          [
            ...context.getImageData(Math.floor(x), Math.floor(y), 1, 1).data,
          ].slice(0, 3),
        );
      },
      [`data:image/png;base64,${bytes.toString("base64")}`, places] as const,
    );
  }

  /** The picture without what lies over it. */
  async picture(): Promise<Picture> {
    const bytes = await this.canvas.screenshot({
      style:
        "#toolbar, #points-shown, #downloaded, #loading, #status { visibility: hidden }",
    });
    const box = (await this.canvas.boundingBox())!;
    const measured = await this.page.evaluate(
      async (url) => {
        const image = Object.assign(new Image(), { src: url });
        await image.decode();
        const context = new OffscreenCanvas(
          image.width,
          image.height,
        ).getContext("2d")!;
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, image.width, image.height);
        const background = [0x15, 0x17, 0x1b] as const;
        let covered = 0;
        const sum = [0, 0, 0];
        // Of the red points, then of the green ones.
        const centres = [
          { x: 0, y: 0, count: 0 },
          { x: 0, y: 0, count: 0 },
        ];
        for (let i = 0; i < data.length; i += 4) {
          const colour = [data[i]!, data[i + 1]!, data[i + 2]!];
          if (
            Math.hypot(
              colour[0]! - background[0],
              colour[1]! - background[1],
              colour[2]! - background[2],
            ) < 12
          )
            continue;
          covered++;
          colour.forEach((value, channel) => {
            sum[channel]! += value;
          });
          centres.forEach((centre, channel) => {
            if (colour[channel]! < 200 || colour[1 - channel]! > 120) return;
            centre.count++;
            centre.x += (i / 4) % image.width;
            centre.y += Math.floor(i / 4 / image.width);
          });
        }
        return {
          covered: covered / (data.length / 4),
          mean: sum.map((value) => value / Math.max(covered, 1)),
          centres: centres.map(({ x, y, count }) => ({
            x: x / count + 0.5,
            y: y / count + 0.5,
          })),
        };
      },
      `data:image/png;base64,${bytes.toString("base64")}`,
    );
    const [red, green] = measured.centres.map(({ x, y }) => ({
      x: box.x + x,
      y: box.y + y,
    }));
    return { ...measured, red: red!, green: green!, bytes };
  }
}

type Picture = {
  /** The share that is not background. */
  readonly covered: number;
  /** Of what is not background. */
  readonly mean: readonly number[];
  /** Where on the page the red points, and the green ones, are on average. */
  readonly red: { readonly x: number; readonly y: number };
  readonly green: { readonly x: number; readonly y: number };
  readonly bytes: Buffer;
};
