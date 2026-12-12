import { makeLas } from "../harness/las.js";
import { serveEndless } from "../endless/server.mjs";
import { App, expect, test as base } from "./app.js";
import { serveFiles } from "./fileServer.js";
import { servePlainly } from "./plainHost.js";

/** A file on the web, opened by its link. */
type Site = Awaited<ReturnType<typeof serveFiles>>;
const test = base.extend<{ site: Site }>({
  site: async ({}, use) => {
    const site = await serveFiles({});
    await use(site);
    site.close();
  },
});

const las = (points: number, seed = 1) =>
  Buffer.from(makeLas({ points, seed }));
const MONDAY = "Mon, 30 Nov 2026 10:00:00 GMT";
const linkTo = (address: string) => `/?file=${encodeURIComponent(address)}`;

async function paste({ page }: App, link: string): Promise<void> {
  // Enter sends nothing while the button is off, until the converter has said that it can run.
  await expect(page.locator("#link-form button")).toBeEnabled();
  await page.locator("#link").fill(link);
  await page.locator("#link").press("Enter");
}

/** The downloads still in this site's storage. */
const leftovers = ({ page }: App) =>
  page.evaluate(async () => {
    const names: string[] = [];
    for await (const name of (
      (await navigator.storage.getDirectory()) as unknown as {
        keys(): AsyncIterable<string>;
      }
    ).keys())
      names.push(name);
    return names.filter((name) =>
      name.startsWith("potree-converter-web-download-"),
    );
  });

test("a pasted link is downloaded, converted and shown, and not downloaded twice", async ({
  app,
  site,
}) => {
  const bytes = las(400_000);
  expect(bytes.length).toBeGreaterThan(8 * 1024 * 1024);
  site.files["/scans/old%20yard.las"] = { bytes, modified: MONDAY };
  await paste(app, `  ${site.url}/scans/old%20yard.las `);
  await app.settled();
  expect(app.page.url()).toContain(`?file=${encodeURIComponent(site.url)}`);
  await expect(app.clouds.first()).toContainText("old yard");
  await expect(app.clouds.first()).toContainText("400,000 points");
  await expect(app.jobs).toHaveCount(0);
  expect(await leftovers(app)).toEqual([]);

  // The same content from the disk is recognised: what was converted is what the server has.
  await app.open("copy.las", bytes);
  await expect(app.jobs).toHaveCount(0);
  await expect(app.clouds).toHaveCount(1);

  // Whoever wants the whole file now waits for ever.
  site.files["/scans/old%20yard.las"] = {
    bytes,
    modified: MONDAY,
    stop: { after: 1000, then: "wait" },
  };
  await app.page.reload();
  await app.settled();
});

base("what was converted stays when its link dies", async ({ page }) => {
  const app = new App(page);
  const site = await serveFiles({ "/scan.las": { bytes: las(20_000) } });
  await page.goto(linkTo(`${site.url}/scan.las`));
  await app.settled();
  site.close();
  await page.reload();
  await app.settled();
  await expect(app.jobs).toHaveCount(0);
});

test("a file that has changed on its server is converted again", async ({
  app,
  site,
}) => {
  site.files["/scan.las"] = { bytes: las(20_000), modified: MONDAY };
  await app.page.goto(linkTo(`${site.url}/scan.las`));
  await app.settled();
  site.files["/scan.las"] = {
    bytes: las(20_000, 2),
    modified: "Tue, 01 Dec 2026 10:00:00 GMT",
  };
  await app.page.reload();
  await expect(app.clouds).toHaveCount(2);
  await app.settled();
});

test("a file converted by an older version is converted again, unless its link is dead", async ({
  app,
  site,
}) => {
  site.files["/scan.las"] = { bytes: las(20_000), modified: MONDAY };
  await app.page.goto(linkTo(`${site.url}/scan.las`));
  await app.settled();
  const made = await app.makeOlder();
  await app.page.reload();
  await app.settled();
  await expect(app.clouds).toHaveCount(1);
  expect(await app.makeOlder()).toBe(made);
  app.page.removeAllListeners("console"); // Chrome itself writes about the dead link.
  site.close();
  await app.page.reload();
  await app.settled();
  await expect(app.jobs).toHaveCount(0);
  expect(await app.makeOlder()).toBe("older");
});

test("a link that leads on to another address, which does not say how long the file is", async ({
  app,
  site,
}) => {
  site.files["/scan.laz"] = { location: "/a8f3" };
  site.files["/a8f3"] = { bytes: app.fixture("format7.laz"), unmeasured: true };
  await app.page.goto(linkTo(`${site.url}/scan.laz`));
  await app.settled();
  await expect(app.clouds.first()).toContainText("scan");
});

test("cancelling a download leaves nothing behind", async ({ app, site }) => {
  site.files["/scan.las"] = {
    bytes: las(400_000),
    stop: { after: 6 * 1024 * 1024, then: "wait" },
  };
  await app.page.goto(linkTo(`${site.url}/scan.las`));
  await expect(app.jobs).toContainText(/Downloading, [1-9]\d?%/);
  expect(await leftovers(app)).toHaveLength(1);
  await app.jobs.getByRole("button", { name: "Cancel" }).click();
  await expect(app.jobs).toHaveCount(0);
  await expect.poll(() => leftovers(app)).toEqual([]);
  await expect.poll(() => site.counts.abandoned).toBe(1);
  await expect(app.page.locator("#message")).toBeEmpty();
});

test("cancelling before the server has answered, and while the file is converted", async ({
  app,
  site,
  browserName,
}) => {
  site.files["/silent.las"] = { silent: true };
  await app.page.goto(linkTo(`${site.url}/silent.las`));
  await app.jobs.getByRole("button", { name: "Cancel" }).click();
  await expect(app.jobs).toHaveCount(0);

  site.files["/scan.las"] = { bytes: las(3_000_000) };
  if (browserName === "webkit") {
    // While the converter works, Playwright's line to WebKit answers after seconds, though the page itself never
    // waits more than 150 ms (measured on 6 December 2026): the conversion would be over before a click arrived.
    await app.page.addInitScript(() => {
      new MutationObserver((_, observer) => {
        const job = document.querySelector("#jobs > li");
        if (!/Sorting|Building/.test(job?.textContent ?? "")) return;
        observer.disconnect();
        [...job!.querySelectorAll("button")]
          .find((button) => button.textContent === "Cancel")!
          .click();
      }).observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    await app.page.goto(linkTo(`${site.url}/scan.las`));
  } else {
    await app.page.goto(linkTo(`${site.url}/scan.las`));
    await expect(app.jobs).toContainText(/Sorting|Building/);
    await app.jobs.getByRole("button", { name: "Cancel" }).click();
  }
  await expect(app.jobs).toHaveCount(0);
  await expect.poll(() => leftovers(app)).toEqual([]);
  await expect(app.clouds).toHaveCount(0);
  await expect(app.page.locator("#message")).toBeEmpty();
});

test("a server that answers late does not replace what was opened in the meantime", async ({
  app,
  site,
}) => {
  site.files["/scan.las"] = { bytes: las(20_000) };
  await app.page.goto(linkTo(`${site.url}/scan.las`));
  await app.settled();
  await app.open("mine.las", las(30_000, 2));
  await expect(app.clouds).toHaveCount(2);
  site.files["/scan.las"] = { silent: true };
  await app.page.reload();
  await app.clouds.filter({ hasText: "mine" }).locator(".cloud").click();
  await app.settled();
  await app.page.waitForTimeout(5500);
  await expect(app.page.locator(".cloud[aria-current]")).toContainText("mine");
});

test("what a closed tab had downloaded is deleted at the next visit, and what another tab downloads is not", async ({
  app,
  site,
  context,
}) => {
  site.files["/scan.las"] = {
    bytes: las(400_000),
    stop: { after: 6 * 1024 * 1024, then: "wait" },
  };
  const [closed, open] = [
    new App(await context.newPage()),
    new App(await context.newPage()),
  ];
  for (const tab of [closed, open]) {
    await tab.page.goto(linkTo(`${site.url}/scan.las`));
    await expect(tab.jobs).toContainText(/Downloading, [1-9]/);
  }
  expect(await leftovers(app)).toHaveLength(2);
  await closed.page.close();
  await app.page.reload();
  await expect.poll(() => leftovers(app)).toHaveLength(1);
  await app.page.waitForTimeout(500);
  expect(await leftovers(app)).toHaveLength(1);
});

test("a file that does not fit is not downloaded", async ({ app, site }) => {
  // On the prototype: in WebKit a method set on navigator.storage itself does not hold after the page's first visit.
  await app.page.addInitScript(() => {
    StorageManager.prototype.estimate = async () => ({
      quota: 12_000_000,
      usage: 2_000_000,
    });
  });
  site.files["/scan.las"] = {
    bytes: las(400_000),
    stop: { after: 5 * 1024 * 1024, then: "wait" },
  };
  await app.page.goto(linkTo(`${site.url}/scan.las`));
  await expect(app.jobs).toContainText(
    "takes about 19 MB, and the browser has 10 MB",
  );
  expect(await leftovers(app)).toEqual([]);
});

test("a disk that fills up during the download", async ({
  app,
  site,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "Only Chrome's DevTools protocol can lower a page's quota.",
  );
  const session = await app.page.context().newCDPSession(app.page);
  await session.send("Storage.overrideQuotaForOrigin", {
    origin: new URL(app.page.url()).origin,
    quotaSize: 6_000_000,
  });
  site.files["/scan.las"] = { bytes: las(400_000) };
  await app.page.goto(linkTo(`${site.url}/scan.las`));
  await expect(app.jobs).toContainText("not enough room");
  expect(await leftovers(app)).toEqual([]);
});

test("a link to an octree opens it as it is", async ({ app }) => {
  const endless = await serveEndless();
  await paste(app, `${endless.url}/brotli/metadata.json`);
  await app.page.waitForURL(/\?octree=/);
  await app.page.goto(linkTo(`${endless.url}/brotli/metadata.json`));
  await app.page.waitForURL(/\?octree=/);
  await app.settled();
  await expect(app.clouds).toHaveCount(0);
  endless.close();
});

base(
  "where the service worker adds the headers, the download does not go through it",
  async ({ page }) => {
    const [host, site] = [
      await servePlainly(),
      await serveFiles({ "/scan.las": { bytes: las(400_000) } }),
    ];
    const app = new App(page);
    await page.goto(host.url);
    await page.waitForFunction(
      () => crossOriginIsolated && navigator.serviceWorker.controller,
    );
    const download = page.waitForResponse(`${site.url}/scan.las`);
    await paste(app, `${site.url}/scan.las`);
    expect((await download).fromServiceWorker()).toBe(false);
    await app.settled();
    site.close();
    host.close();
  },
);

base("a download whose writer does not start says so", async ({ page }) => {
  const site = await serveFiles({ "/scan.las": { bytes: las(20_000) } });
  await page.route(/fileWriter/, (route) => route.abort());
  await page.goto(linkTo(`${site.url}/scan.las`));
  await expect(page.locator(".job.failed [role=alert]")).toContainText(
    "could not be written",
  );
  site.close();
});

base.describe("what is wrong with a link is said", () => {
  for (const { name, file, says } of [
    { name: "nothing there", file: { status: 404 }, says: "answers 404" },
    {
      name: "a page instead of a file",
      file: { bytes: Buffer.from("<!doctype html><title>Download</title>") },
      says: "does not lead to a LAS or LAZ file",
    },
    {
      name: "an empty file",
      file: {},
      says: "does not lead to a LAS or LAZ file",
    },
    {
      name: "a site that does not let others read",
      file: { bytes: las(1000), closed: true },
      says: "does not let other pages read its files",
    },
    {
      name: "a connection that breaks",
      file: {
        bytes: las(400_000),
        stop: { after: 6 * 1024 * 1024, then: "hang up" },
      },
      says: "The connection was lost",
    },
    {
      name: "a damaged file",
      file: { bytes: las(1000).subarray(0, 300) },
      says: "This file is incomplete",
    },
  ] as const) {
    base(name, async ({ page }) => {
      const site = await serveFiles({ "/scan.laz": file });
      await page.goto(linkTo(`${site.url}/scan.laz`));
      const app = new App(page);
      await expect(page.locator(".job.failed [role=alert]")).toContainText(
        says,
      );
      expect(await leftovers(app)).toEqual([]);
      site.close();
    });
  }

  base("not a link", async ({ page }) => {
    await page.goto("/");
    const app = new App(page);
    for (const text of [
      "",
      "scan.laz",
      "file:///scan.laz",
      "javascript:alert(1)",
    ]) {
      await paste(app, text);
      await expect(page.locator("#message")).toHaveText(
        "This is not a link. It has to begin with https://",
      );
      expect(new URL(page.url()).search).toBe("");
      await page.locator("#message").evaluate((element) => {
        element.textContent = "";
      });
    }
  });
});
