// The viewers and the datasets of the comparison. Every viewer is opened from a page on this machine or from its
// official hosted page; the data from DATA (default http://localhost:4400, scripts/compare-viewers/serve.mjs).
const OURS = process.env.OURS ?? "http://localhost:4300";
const DATA = process.env.DATA ?? "http://localhost:4400";
const PAGES = process.env.PAGES ?? "http://localhost:4401";

export const DATASETS = {
  // Midtown, 95 M points, 518 MB of LAZ, converted by each viewer's own pipeline (prepare.sh).
  midtown: {
    ours: `${DATA}/midtown/ours/metadata.json`,
    copc: `${DATA}/midtown/midtown.copc.laz`,
  },
  // One COPC file of the Netherlands (AHN), read from AWS as published.
  nl: {
    copc: "https://open-lidar-data.s3.eu-central-1.amazonaws.com/data/NL/AHN/AHN4_2020-2022/copc/C_01CZ2.copc.laz",
    // From the file's LAS header: x 145,000-150,000, y 600,000-603,341 (RD New), 352,358,335 points.
    centre: [147_500, 601_670, 10],
    metres: 4_500,
  },
};

/** Installed before the page loads: the points ours chose to draw, read from the viewer instead of draw calls. */
function countOurDrawnPoints() {
  window.__cvPoints = () =>
    window.viewer?.shown?.open?.drawn?.reduce(
      (sum, node) => sum + node.numPoints,
      0,
    ) ?? 0;
}

// Potree 1.8.2, the release build, upstream's examples/viewer.html opening ?cloud= (prepare.sh writes compare.html).
// It reads the same octree as ours: Potree 1.8 reads PotreeConverter 2.0 octrees, BROTLI included.
const potree18Url = (d) =>
  `${PAGES}/examples/compare.html?cloud=${encodeURIComponent(d.ours)}`;
const potree18Report = () => ({
  budget: window.viewer?.getPointBudget?.(),
  visible: window.viewer?.scene?.pointclouds?.[0]?.numVisiblePoints,
});

export const VIEWERS = {
  // Ours, WebGPU (the default where there is a GPU).
  ours: {
    url: (d) => `${OURS}/?octree=${encodeURIComponent(d.ours)}`,
    points: countOurDrawnPoints,
  },
  // Ours forced to WebGL: the points are counted from the draw calls, as for the others.
  "ours-webgl": {
    url: (d) => `${OURS}/?renderer=webgl&octree=${encodeURIComponent(d.ours)}`,
    report: () => ({
      budget: window.viewer?.quality?.points,
      most: window.viewer?.limits?.points?.most,
    }),
  },
  potree18: { url: potree18Url, report: potree18Report },
  // The same, with the point budget that ours reaches on this machine at the same view (about 10 M).
  "potree18-10M": {
    url: (d) => `${potree18Url(d)}&budget=10000000`,
    report: potree18Report,
  },
  // Potree 1.8.2's own COPC example page (budget 2 M as the example sets it), ?r=<address>.
  "potree18-copc": {
    url: (d) => `${PAGES}/examples/copc.html?r=${encodeURIComponent(d.copc)}`,
    report: potree18Report,
  },
  // iTowns, its official hosted example, reading COPC by range requests.
  itowns: {
    url: (d) =>
      `https://www.itowns-project.org/itowns/examples/copc_simple_loader.html?copc=${encodeURIComponent(d.copc)}`,
  },
  // Giro3D, its official hosted example (2.0.9 on 6 Dec 2026). /latest/ redirects there and drops the query.
  // No global handle: points from draw calls.
  giro3d: {
    url: (d) =>
      `https://giro3d.org/examples/copc.html?dataset=${encodeURIComponent(d.copc)}`,
  },
  // Ours on the Netherlands: the whole country, flown to the file, as a person would. Same COPC files on S3.
  "ours-country": {
    url: () => `${OURS}/?country=netherlands`,
    points: countOurDrawnPoints,
    after: async (page, d) => {
      await page.waitForFunction(() => window.viewer?.shown?.open, null, {
        timeout: 60_000,
      });
      await page.evaluate(
        ([centre, metres]) => window.viewer.flyTo(centre, metres),
        [d.centre, d.metres],
      );
    },
  },
};
