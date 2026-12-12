// Serves the octree of terrain.mjs to pages of any origin, and counts what they ask for.
// By hand: node e2e/endless/server.mjs 4502, then /?octree=http://localhost:4502/brotli/metadata.json
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { hierarchyBytes, metadata, nodeBytes } from "./terrain.mjs";

const ACCESS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Expose-Headers": "Content-Range",
  "Cache-Control": "no-store",
};
/** What /whole/octree.bin would send to whoever does not stop it. */
const WHOLE_FILE_BYTES = 4e9;

/**
 * /plain/ and /brotli/ hold the octree in both encodings, /whole/ ignores the
 * Range header as simple servers do, /closed/ lets no other origin read it,
 * /hollow/ has no points in its first node, /unfinished/ has only metadata.json.
 */
export async function serveEndless(port = 0) {
  const counts = {
    requests: 0,
    nodes: 0,
    pieces: 0,
    cancelled: 0,
    atOnce: 0,
    mostAtOnce: 0,
    bytes: 0,
  };
  /** Set by a test: how long each answer takes, and whether the nodes cannot be read now. */
  const conditions = { delay: 0, failing: false };
  const server = createServer((request, response) => {
    void answer(request, response).catch((error) => {
      console.error(error);
      response.destroy();
    });
  });

  async function answer(request, response) {
    const [, folder = "", file = ""] =
      /^\/(\w+)\/([\w.]+)$/.exec(
        new URL(request.url, "http://localhost").pathname,
      ) ?? [];
    const access = folder === "closed" ? {} : ACCESS;
    if (request.method === "OPTIONS")
      return void response.writeHead(204, access).end();
    counts.requests++;
    counts.atOnce++;
    counts.mostAtOnce = Math.max(counts.mostAtOnce, counts.atOnce);
    response.on("close", () => {
      counts.atOnce--;
      if (!response.writableFinished) counts.cancelled++;
    });
    if (conditions.delay)
      await new Promise((resolve) => setTimeout(resolve, conditions.delay));
    if (response.destroyed) return;

    const encoding = folder === "brotli" ? "BROTLI" : "DEFAULT";
    if (file === "metadata.json")
      return void response
        .writeHead(200, { ...access, "Content-Type": "application/json" })
        .end(metadata(encoding));
    if (
      folder === "unfinished" ||
      (file !== "hierarchy.bin" && file !== "octree.bin")
    )
      return void response.writeHead(404, access).end();
    if (conditions.failing) return void response.writeHead(503, access).end();
    if (folder === "whole") return sendWhole(response, access);

    const [, first, last] =
      /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "") ?? [];
    if (first === undefined) return void response.writeHead(400, access).end();
    const [start, length] = [
      BigInt(first),
      Number(BigInt(last) - BigInt(first)) + 1,
    ];
    const bytes =
      file === "hierarchy.bin"
        ? hierarchyBytes(start, encoding, folder === "hollow")
        : nodeBytes(start, encoding);
    if (length !== bytes.length)
      throw new Error(
        `${file} has ${bytes.length} bytes at ${first}, and ${length} were asked for.`,
      );
    counts[file === "hierarchy.bin" ? "pieces" : "nodes"]++;
    counts.bytes += bytes.length;
    response
      .writeHead(206, {
        ...access,
        "Content-Type": "application/octet-stream",
        "Content-Length": bytes.length,
        "Content-Range": `bytes ${first}-${last}/*`,
      })
      .end(bytes);
  }

  function sendWhole(response, access) {
    response.writeHead(200, {
      ...access,
      "Content-Type": "application/octet-stream",
      "Content-Length": WHOLE_FILE_BYTES,
    });
    const part = Buffer.alloc(65_536);
    const send = () => {
      while (!response.destroyed) {
        counts.bytes += part.length;
        if (!response.write(part)) return void response.once("drain", send);
      }
    };
    send();
  }

  await new Promise((resolve) => server.listen(port, resolve));
  const { port: taken } = server.address();
  return {
    url: `http://localhost:${taken}`,
    counts,
    conditions,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log((await serveEndless(Number(process.argv[2] ?? 4502))).url);
