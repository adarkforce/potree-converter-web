# Web APIs

Adopt an API only for a measured gain or a step less for the person, always with a fallback. Recheck at each release in MDN's browser-compat-data (last: 8.1.12, 3 December 2026).

## In use

| API | For | Fallback |
| --- | --- | --- |
| Wasm threads, `SharedArrayBuffer` | converter | message naming missing headers |
| memory64 (Chrome, Edge 133, Firefox 134) | clouds over 100 million points | wasm32 |
| OPFS sync handles | octree storage | message |
| Web Locks | one tab cleans storage | message |
| `storage.persist()` | no eviction | may be evicted |
| WebGPU (Chrome 113, Safari 26, Firefox 141 Windows) | up to 50 million points | WebGL, 2,000 nodes |
| Cache API, `storage.estimate()` | country nodes, 250 MB to 4 GB | 1 GB, or download again |
| `saveData` (Chromium) | fewer points on phones | as many as fit |
| Screen Wake Lock | no sleep while converting | none |
| `showDirectoryPicker` (Chromium) | save octree to a folder | three downloads |
| `EXT_clip_control` (Chrome 122, Safari 17.4, Firefox 159) | WebGL 32-bit reversed depth | 24-bit depth |

## Rejected

| API | Why not |
| --- | --- |
| Document-Isolation-Policy | Chromium only; others still need COOP and COEP |
| OffscreenCanvas, `scheduler.yield` | No long tasks on the page. `scheduler.yield`, and OffscreenCanvas with WebGPU in a worker, are not in Safari |
| JSPI | Converter never waits for JavaScript |
| `-msimd128` | No gain on 95 million points |
| Relaxed SIMD, branch hinting | No hot spot; second build |
| Storage Buckets, Compute Pressure, `readwrite-unsafe` | Chromium only, small gain |
| Service worker cache | Would have to share the isolating worker on GitHub Pages |
| `fetch` `priority` | Six host names: requests hardly wait |
| `toResizableBuffer`, `Atomics.waitAsync`, dictionaries | Only shorter code, or no measured gain |
| WebTransport, WebRTC | Need our own server |

Later, if asked: File Handling for `.laz`; a notification when a conversion ends.
