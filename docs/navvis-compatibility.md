# Our octrees and NavVis's point streaming

**Works:** a client written from NavVis's *Point Streaming API Usage Guide* reads our Brotli octree unchanged. On Autzen it got all 110,000 points, each with the source LAS's position, intensity and colour.

**Not shown:** that IVION would host our octree; NavVis's own C++ sample against our files; a cloud large enough to have proxy nodes; IVION's log-in and signed URLs.

## The guide

[The guide](https://knowledge.navvis.com/docs/point-streaming-api-usage-guide) (IVION 11.9.5 or later, read 6 December 2026) tells third-party apps how to read clouds IVION serves. It does not cover import. The format is Potree 2.0, Brotli only, read with `Range` requests. It omits the byte order of Morton codes; our client follows Potree 2.0's reader, and the comparison proves it right. IVION's clouds carry `normal_oct16`, ours the LAS attributes; a client reading blocks by the metadata's sizes handles both.

## What was run

`e2e/library/navvis.spec.ts`, one run in Chrome 158 on macOS: it converts `autzen_trim.las`, serves the files under a fake signed URL, and reads them with `e2e/navvis/client.js`, written from the guide without potree-core. 87 nodes, 89 requests, no console errors. Chrome 158 has no Brotli `DecompressionStream`, so the test server decodes with Node's zlib, as the guide allows.

```bash
npm ci && npm run build -w potree-converter-web
npm run test:e2e -- --project=library e2e/library/navvis.spec.ts
```

![The cloud from above, in colour and intensity](navvis-compatibility.png)
