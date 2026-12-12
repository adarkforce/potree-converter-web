// Writes into the package which compiled modules it has. `--check` only says whether that is so.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const PACKAGE = new URL("../packages/converter/", import.meta.url);
const SOURCE = new URL("src/worker/converterMark.ts", PACKAGE);

const hash = createHash("sha256");
for (const name of ["potree_converter.wasm", "potree_converter64.wasm"])
  hash.update(readFileSync(new URL(`wasm/${name}`, PACKAGE)));
const before = readFileSync(SOURCE, "utf8");
const after = before.replace(
  /CONVERTER_MARK = ".*"/,
  `CONVERTER_MARK = "${hash.digest("hex").slice(0, 12)}"`,
);
if (process.argv.includes("--check")) {
  if (after !== before)
    throw new Error(
      "The compiled modules have changed: run node scripts/mark-converter.mjs and commit converterMark.ts with them.",
    );
} else writeFileSync(SOURCE, after);
