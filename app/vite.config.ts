import { createHash } from "node:crypto";
import {
  cpSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const WASM = fileURLToPath(
  new URL("../packages/converter/wasm", import.meta.url),
);
const SERVED = fileURLToPath(new URL("./public/wasm", import.meta.url));
/** Served with the demo: the licences of what it contains ask for it. */
const LICENCES = ["../LICENSE", "../THIRD_PARTY_NOTICES.md"].map((path) =>
  fileURLToPath(new URL(path, import.meta.url)),
);
const SERVED_LICENCES = fileURLToPath(
  new URL("./public/licences.txt", import.meta.url),
);

/** GitHub Pages serves the app from /<repository>/: the workflow sets BASE_PATH. */
const base = process.env.BASE_PATH ?? "/";

/**
 * Copies the converter into public/wasm/<hash of its files>/. The files keep
 * their names, because its threads load them by name, and the directory changes
 * with them, so a browser never mixes an old file with a new one.
 */
function serveWasm(): string {
  const hash = createHash("sha256");
  for (const name of readdirSync(WASM).sort())
    hash.update(readFileSync(`${WASM}/${name}`));
  const directory = hash.digest("hex").slice(0, 12);
  rmSync(SERVED, { recursive: true, force: true });
  cpSync(WASM, `${SERVED}/${directory}`, { recursive: true });
  return `${base}wasm/${directory}/`;
}

/** The converter's threads share memory, which browsers allow only to isolated pages. */
const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

/**
 * The browser itself then stops anything the page would send elsewhere. Not what
 * its workers would: a worker from a file has the policy of that file's own
 * headers, and the demo's host sends none. Blobs: potree-core's decoders are
 * workers made from one. Only in the built page, because Vite's development
 * server injects scripts.
 */
const contentSecurityPolicy: Plugin = {
  name: "content-security-policy",
  apply: "build",
  transformIndexHtml: () => [
    {
      tag: "meta",
      injectTo: "head-prepend",
      attrs: {
        "http-equiv": "Content-Security-Policy",
        // connect.js narrows this to one site, or none.
        content:
          "default-src 'self'; connect-src 'self' https: http:; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; object-src 'none'",
      },
    },
    {
      tag: "script",
      injectTo: "head-prepend",
      attrs: { src: `${base}connect.js` },
    },
  ],
};

function serveLicences(): void {
  writeFileSync(
    SERVED_LICENCES,
    LICENCES.map((path) => readFileSync(path, "utf8")).join("\n\n"),
  );
}

export default defineConfig(({ isPreview }) => {
  if (!isPreview) serveLicences();
  return {
    base,
    plugins: [contentSecurityPolicy],
    define: isPreview ? {} : { __WASM_URL__: JSON.stringify(serveWasm()) },
    resolve: { dedupe: ["three"] },
    // Its worker is found next to its own module, so it must not be moved into a bundle of dependencies.
    optimizeDeps: { exclude: ["potree-converter-web"] },
    worker: { format: "es" },
    build: { target: "es2023" },
    server: { port: 4173, strictPort: true, headers },
    preview: { port: 4173, strictPort: true, headers },
  };
});
