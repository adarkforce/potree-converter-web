// Static files with Range requests, CORS and the headers a cross-origin-isolated page needs to read them.
//   node scripts/compare-viewers/serve.mjs PORT DIRECTORY [--isolated]
// --isolated also sends COOP/COEP, for pages that need SharedArrayBuffer.
import { resolve } from "node:path";
import { listenWith, staticFiles } from "../../e2e/serve.mjs";

const [port, dir, flag] = process.argv.slice(2);
const root = resolve(dir);
const handler = staticFiles({
  root,
  cors: true,
  range: true,
  index: true,
  headersOnMissing: true,
  isolated: flag === "--isolated",
  headers: { "Cache-Control": "no-store" },
});

await listenWith(handler, Number(port), "127.0.0.1");
console.log(`serving ${root} on http://localhost:${port}`);
