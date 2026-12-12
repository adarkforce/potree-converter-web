// The one static file server of the tests and scripts: each caller picks only what its page needs, so a page that
// must work without the isolation headers (GitHub Pages, say) is not served with them by accident.
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import {
  extname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
} from "node:path";

const CONTENT_TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".bin": "application/octet-stream",
};

/** What a page needs to be cross-origin isolated, and so to use SharedArrayBuffer. */
export const ISOLATION = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

/** What a page of another origin needs to read the files, including the length and range of a partial answer. */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range",
  "Cross-Origin-Resource-Policy": "cross-origin",
};

/** The bytes a Range header asks for, as the first and last: "-500" is the last 500, "500-" is from 500 on. */
function requestedBytes(header, size) {
  const match = /bytes=(\d*)-(\d*)/.exec(header ?? "");
  if (!match) return null;
  const start = match[1] === "" ? size - Number(match[2]) : Number(match[1]);
  const end =
    match[1] !== "" && match[2] !== ""
      ? Math.min(Number(match[2]), size - 1)
      : size - 1;
  return { start, end };
}

/** The file a request names inside root, or undefined. With `index`, a directory means its index.html. */
function locate(root, request, index) {
  let path;
  try {
    path = normalize(
      join(
        root,
        decodeURIComponent(new URL(request.url, "http://localhost").pathname),
      ),
    );
  } catch {
    return undefined;
  }
  // Inside root, not only starting with its name: /root-other would pass that test.
  const inside = relative(root, path);
  if (inside.startsWith("..") || isAbsolute(inside)) return undefined;
  let stat = statSync(path, { throwIfNoEntry: false });
  if (index && stat?.isDirectory()) {
    path = join(path, "index.html");
    stat = statSync(path, { throwIfNoEntry: false });
  }
  return stat?.isFile() ? { path, size: stat.size } : undefined;
}

/**
 * A request handler that serves the files under `root`.
 * - `headers`: sent with every answer that has a file (for example Cache-Control).
 * - `isolated`: adds the isolation headers.  `cors`: adds the cross-origin ones and answers OPTIONS.
 * - `range`: answers Range requests with 206.  `index`: a directory means its index.html.
 * - `headersOnMissing`: the same headers on a 404, for pages that read the status across origins.
 * - `transform(path, bytes)`: changes the bytes of a file before it is sent (reads it whole).
 * @param {{ root: string, headers?: Record<string, string>, isolated?: boolean, cors?: boolean, range?: boolean, index?: boolean, headersOnMissing?: boolean, transform?: (path: string, bytes: Buffer) => Buffer | string }} options
 */
export function staticFiles({
  root,
  headers = {},
  isolated = false,
  cors = false,
  range = false,
  index = false,
  headersOnMissing = false,
  transform,
}) {
  const base = resolve(root);
  const answerHeaders = {
    ...(cors ? CORS : {}),
    ...(isolated ? ISOLATION : {}),
    ...(range ? { "Accept-Ranges": "bytes" } : {}),
    ...headers,
  };
  return (request, response) => {
    if (cors && request.method === "OPTIONS")
      return void response.writeHead(204, answerHeaders).end();
    const file = locate(base, request, index);
    if (!file)
      return void response
        .writeHead(404, headersOnMissing ? answerHeaders : {})
        .end();
    const type = {
      "Content-Type":
        CONTENT_TYPES[extname(file.path)] ?? "application/octet-stream",
    };
    const part = range
      ? requestedBytes(request.headers.range, file.size)
      : null;
    const head = request.method === "HEAD";
    if (part) {
      response.writeHead(206, {
        ...answerHeaders,
        ...type,
        "Content-Range": `bytes ${part.start}-${part.end}/${file.size}`,
        "Content-Length": part.end - part.start + 1,
      });
      return void (head
        ? response.end()
        : createReadStream(file.path, part).pipe(response));
    }
    if (transform) {
      const body = transform(file.path, readFileSync(file.path));
      return void response
        .writeHead(200, { ...answerHeaders, ...type })
        .end(head ? undefined : body);
    }
    response.writeHead(200, {
      ...answerHeaders,
      ...type,
      "Content-Length": file.size,
    });
    if (head) response.end();
    else createReadStream(file.path).pipe(response);
  };
}

/** Starts a server with this handler, and resolves to it once it listens. */
export function listenWith(handler, port, host) {
  const server = createServer(handler);
  return new Promise((done) => server.listen(port, host, () => done(server)));
}
