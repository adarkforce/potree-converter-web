// Medians of the rows of measure.mjs, as the table of docs/comparison.md: node summarize.mjs compare.jsonl
// "MB per M points": memory above the same Chrome with an empty page (peakMB - baseMB), per million points shown at rest.
import { readFileSync } from "node:fs";
const rows = readFileSync(process.argv[2], "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l))
  .filter((r) => r.run > 0);
const median = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};
const range = (xs) => {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  return s.length ? `${s[0]}–${s.at(-1)}` : "–";
};
const millions = (n) => (n == null ? "–" : (n / 1e6).toFixed(2) + " M");
const groups = Object.groupBy(rows, (r) => `${r.dataset} ${r.viewer}`);
console.log(
  "| dataset | viewer | runs | first picture s | full detail s | points at rest | moving | at rest after moving | p50/p95/p99 ms | long frames | peak MB (above empty) | MB per M points | data MB | load |",
);
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const [key, g] of Object.entries(groups)) {
  const [dataset, viewer] = key.split(" ");
  const aboveEmpty = g.map((r) => r.peakMB - r.baseMB);
  const perMillionPoints = g.map((r) =>
    r.points ? Math.round((r.peakMB - r.baseMB) / (r.points / 1e6)) : null,
  );
  console.log(
    `| ${dataset} | ${viewer} | ${g.length} | ${median(g.map((r) => r.firstPicture))} (${range(g.map((r) => r.firstPicture))}) | ${median(g.map((r) => r.fullDetail))} (${range(g.map((r) => r.fullDetail))}) | ${millions(median(g.map((r) => r.points)))} | ${millions(median(g.map((r) => r.movingPoints)))} | ${millions(median(g.map((r) => r.pointsAfter)))} | ${median(g.map((r) => r.p50))}/${median(g.map((r) => r.p95))}/${median(g.map((r) => r.p99))} | ${g.map((r) => r.loaf).join(",")} | ${median(g.map((r) => r.peakMB))} (${median(aboveEmpty)}) | ${median(perMillionPoints)} | ${median(g.map((r) => r.mb))} | ${range(g.map((r) => r.load))} |${g.some((r) => r.errors?.length) ? " errors: " + g.find((r) => r.errors?.length).errors[0] : ""}`,
  );
}
