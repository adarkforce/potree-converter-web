// Serves the repository as plain files, to this computer only, with the two headers the converter needs. No bundler: this is the library as a browser sees it.
import { createServer } from "node:http";
import { resolve } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { staticFiles } from "../serve.mjs";

const root = resolve(import.meta.dirname, "../..");
const port = Number(process.env.PORT ?? 4174);

/** Chrome has no Brotli for pages. Takes and returns the nodes of an octree, each after its size (u32). */
async function decompress(request, response) {
  const parts = [];
  for await (const part of request) parts.push(part);
  const body = Buffer.concat(parts);
  const out = [];
  for (let at = 0; at < body.length;) {
    const end = at + 4 + body.readUInt32LE(at);
    const node = brotliDecompressSync(body.subarray(at + 4, end));
    const size = Buffer.alloc(4);
    size.writeUInt32LE(node.length);
    out.push(size, node);
    at = end;
  }
  response.writeHead(200).end(Buffer.concat(out));
}

const files = staticFiles({ root, isolated: true });

createServer((request, response) => {
  if (request.method === "POST" && request.url === "/brotli") {
    decompress(request, response).catch((error) =>
      response.writeHead(500).end(String(error)),
    );
    return;
  }
  files(request, response);
}).listen(port, "localhost", () => console.log(`http://localhost:${port}`));
