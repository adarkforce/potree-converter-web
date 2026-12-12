import { expect, test } from "./harness.js";

type Node = {
  name: string;
  level: number;
  points: number;
  positions: Float64Array;
  rgb: Uint16Array;
  intensity: Uint16Array;
};
type Cloud = {
  metadata: { version: string; encoding: string; points: number };
  nodes: Node[];
  brotli: string;
};
/** What e2e/navvis/client.js exports. */
type Client = {
  readCloud(urlOf: (subPath: string) => string): Promise<Cloud>;
  drawFromAbove(cloud: Cloud): void;
};

/**
 * Whether a client written as NavVis's "Point Streaming API Usage Guide" describes reads our octree unchanged:
 * the files under {signed_base_url}/{site_id}/{storage_prefix}/cloud/, each with the query string a signed
 * CloudFront URL carries, and the points of each node through a Range request. See docs/navvis-compatibility.md.
 */
test("an IVION point-streaming client reads our BROTLI octree, every point as in the source", async ({
  lab,
}, testInfo) => {
  const problems: string[] = [];
  lab.on("pageerror", (error) => problems.push(String(error)));
  lab.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });

  const converted = await lab.evaluate(async () => {
    const result = await harness.convert(
      await harness.fetchFile("/app/public/samples/autzen_trim.las"),
      { encoding: "brotli" },
    );
    const base64 = async (name: string) => {
      const bytes = new Uint8Array(
        await (
          await harness.library.openOctreeFile(result.id, name)
        ).arrayBuffer(),
      );
      let text = "";
      for (let at = 0; at < bytes.length; at += 0x8000)
        text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      return btoa(text);
    };
    return {
      points: result.points,
      files: Object.fromEntries(
        await Promise.all(
          ["metadata.json", "hierarchy.bin", "octree.bin"].map(async (name) => [
            name,
            await base64(name),
          ]),
        ),
      ),
    };
  });
  const files = new Map(
    Object.entries(converted.files as Record<string, string>).map(
      ([name, text]) => [name, Buffer.from(text, "base64")],
    ),
  );

  const requests: { file: string; range: string | null }[] = [];
  await lab.route("**/ivion-cdn/**", async (route) => {
    const url = new URL(route.request().url());
    const match = /^\/ivion-cdn\/42\/datasets\/autzen\/cloud\/([\w.]+)$/.exec(
      url.pathname,
    );
    const file = match?.[1];
    const body = file === undefined ? undefined : files.get(file);
    if (file === undefined || !body || !url.searchParams.get("Signature"))
      return route.fulfill({ status: 403 });
    const range = route.request().headers()["range"] ?? null;
    requests.push({ file, range });
    const asked = range ? /^bytes=(\d+)-(\d+)$/.exec(range) : null;
    if (!asked)
      return route.fulfill({
        status: 200,
        body,
        headers: { "Accept-Ranges": "bytes" },
      });
    const [first, last] = [
      Number(asked[1]),
      Math.min(Number(asked[2]), body.length - 1),
    ];
    return route.fulfill({
      status: 206,
      body: body.subarray(first, last + 1),
      headers: {
        "Content-Range": `bytes ${first}-${last}/${body.length}`,
        "Accept-Ranges": "bytes",
      },
    });
  });

  const read = await lab.evaluate(async () => {
    const client = "/e2e/navvis/client.js";
    const { readCloud, drawFromAbove } = (await import(client)) as Client;
    const signed =
      "?Policy=eyJ0ZXN0Ijp0cnVlfQ__&Signature=test&Key-Pair-Id=TEST";
    const cloud = await readCloud(
      (subPath: string) =>
        `${location.origin}/ivion-cdn/42/datasets/autzen/${subPath}${signed}`,
    );

    // The source, read straight from its LAS records: the same points, in steps of its own grid.
    const las = new DataView(
      await (await fetch("/app/public/samples/autzen_trim.las")).arrayBuffer(),
    );
    const [POINT_DATA_AT, POINT_FORMAT, RECORD_LENGTH, POINT_COUNT] = [
      96, 104, 105, 107,
    ];
    const [SCALES, OFFSETS] = [
      [131, 139, 147],
      [155, 163, 171],
    ];
    const format = las.getUint8(POINT_FORMAT) & 0x3f;
    const rgbAt = (
      { 2: 20, 3: 28, 5: 28, 7: 30, 8: 30 } as Record<number, number>
    )[format];
    if (rgbAt === undefined)
      throw new Error(`LAS point format ${format} has no colours`);
    const [start, length, count] = [
      las.getUint32(POINT_DATA_AT, true),
      las.getUint16(RECORD_LENGTH, true),
      las.getUint32(POINT_COUNT, true),
    ];
    const scale = SCALES.map((at) => las.getFloat64(at, true));
    const offset = OFFSETS.map((at) => las.getFloat64(at, true));
    const source: string[] = [];
    for (let i = 0, at = start; i < count; i++, at += length) {
      source.push(
        [
          las.getInt32(at, true),
          las.getInt32(at + 4, true),
          las.getInt32(at + 8, true),
          las.getUint16(at + 12, true),
          ...[0, 2, 4].map((channel) =>
            las.getUint16(at + rgbAt + channel, true),
          ),
        ].join(),
      );
    }
    const decoded: string[] = [];
    for (const { positions, rgb, intensity, points } of cloud.nodes) {
      for (let point = 0; point < points; point++) {
        const place = Array.from(
          positions.subarray(point * 3, point * 3 + 3),
          (value, axis) => Math.round((value - offset[axis]!) / scale[axis]!),
        );
        decoded.push(
          [
            ...place,
            intensity[point],
            ...rgb.subarray(point * 3, point * 3 + 3),
          ].join(),
        );
      }
    }
    source.sort();
    decoded.sort();
    const differs = decoded.findIndex((row, i) => row !== source[i]);
    drawFromAbove(cloud);
    return {
      brotli: cloud.brotli,
      format,
      version: cloud.metadata.version,
      encoding: cloud.metadata.encoding,
      metadataPoints: cloud.metadata.points,
      hierarchyPoints: cloud.nodes.reduce((sum, node) => sum + node.points, 0),
      nodes: cloud.nodes.length,
      deepest: Math.max(...cloud.nodes.map((node) => node.level)),
      rootLoaded: cloud.nodes.some(
        (node) => node.name === "r" && node.points > 0,
      ),
      sourcePoints: source.length,
      decodedPoints: decoded.length,
      firstDifference:
        differs === -1 && decoded.length === source.length
          ? null
          : [source[differs], decoded[differs]],
      colours: new Set(
        cloud.nodes.flatMap(({ rgb }) => Array.from(rgb.subarray(0, 300))),
      ).size,
      intensities: new Set(
        cloud.nodes.flatMap(({ intensity }) =>
          Array.from(intensity.subarray(0, 100)),
        ),
      ).size,
    };
  });

  await lab.screenshot({ path: testInfo.outputPath("navvis-client.png") });
  testInfo.annotations.push({
    type: "navvis",
    description: JSON.stringify({ ...read, requests: requests.length }),
  });
  console.log(
    JSON.stringify({
      ...read,
      requests: requests.length,
      ranged: requests.filter((r) => r.range).length,
    }),
  );

  expect(read).toMatchObject({
    version: "2.0",
    encoding: "BROTLI",
    rootLoaded: true,
    firstDifference: null,
  });
  expect(read.deepest).toBeGreaterThan(0);
  expect(read.hierarchyPoints).toBe(read.metadataPoints);
  expect(read.decodedPoints).toBe(read.metadataPoints);
  expect(read.decodedPoints).toBe(read.sourcePoints);
  expect(read.colours).toBeGreaterThan(10);
  expect(read.intensities).toBeGreaterThan(10);
  expect(
    requests.filter((r) => r.file === "octree.bin").every((r) => r.range),
  ).toBe(true);
  expect(problems).toEqual([]);
});
