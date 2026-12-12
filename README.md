# potree-converter-web

Convert LAS and LAZ point clouds to [Potree](https://github.com/potree/potree) 2 in the browser, and view them. There is no server: the file never leaves the computer.

**[Open the demo](https://adarkforce.github.io/potree-converter-web/)** · [Package documentation](packages/converter/README.md) · [Benchmarks](docs/benchmarks.md)

![Manhattan, 2.4 million points, converted in the page and coloured by elevation](docs/manhattan.jpg)

- **The converter** is [PotreeConverter](https://github.com/potree/PotreeConverter) 2, in C++, compiled to WebAssembly with threads. 95 million points convert in about 17 seconds, and 11 copies of them, a billion points, in 3 minutes and under 3 GB of memory. It is an npm package with no dependencies.
- **The viewer** of the demo draws up to 50 million points at once with WebGPU compute shaders, and falls back to WebGL. It loads only what the view needs.
- **Whole countries, unconverted.** The demo opens the Netherlands, Denmark and Switzerland, 700 to 950 billion points each, straight from their public COPC files.

## Quick start

It is not on npm yet. Build it from this repository, and install the file that comes out in your project:

```bash
npm ci
npm run build -w potree-converter-web
npm pack -w potree-converter-web
```

The page needs two HTTP headers, and the package's `wasm` folder has to be served as it is: the [package's README](packages/converter/README.md#set-up) shows both, and the set-up for Vite, webpack, Next.js and esbuild.

```js
import { PotreeConverter, UnsupportedFileError } from "potree-converter-web";

const converter = new PotreeConverter({ wasmUrl: "/wasm/" });
const support = await converter.checkSupport();
if (!support.ok) throw new Error(support.reason);

input.addEventListener("change", async () => {
  try {
    const octree = await converter.convert(input.files[0], {
      onProgress: ({ phase, progress }) => console.log(phase, `${Math.round(progress * 100)}%`),
    });
    console.log(`${octree.points} points, stored in the browser as ${octree.id}`);
  } catch (error) {
    if (error instanceof UnsupportedFileError) alert(error.message); // written for the person who chose the file
    else throw error;
  }
});
```

To show it, with [potree-core](https://github.com/tentone/potree-core) and three.js:

```js
import { Potree } from "potree-core";
import { OctreeRequestManager } from "potree-converter-web";

const potree = new Potree();
const cloud = await potree.loadPointCloud("metadata.json", new OctreeRequestManager(octree.id));
scene.add(cloud);
// In the render loop: potree.updatePointClouds([cloud], camera, renderer);
```

Converted octrees can be listed, exported to a folder and deleted: [stored octrees](packages/converter/README.md#stored-octrees).

## In the demo

- Open a LAS or LAZ file from the disk, drop it on the page, or paste a link (`?file=https://example.org/scan.laz`). The server has to allow other sites to read the file (CORS).
- Open a Potree octree that is already on a web server: `?octree=https://example.org/cloud/metadata.json`.
- Open a country: `?country=netherlands`, `denmark` or `switzerland`.
- Colour by the scan's colours, elevation, intensity, classification or returns; measure distances; look from the top, front or side.
- Converted clouds stay in the browser for the next visit, and can be saved as Potree files.

## How fast it is

On a MacBook with an Apple M2 Pro, in Chrome 158:

| What | Result |
| --- | --- |
| Convert Midtown Manhattan, 95.5 million points | 17 to 18 s |
| Convert 1.05 billion points (11 copies of that scan) | 180 to 183 s, 2.8 GB of memory |
| Open the Netherlands, 947 billion points, from AWS | whole country on screen in 2.2 to 3.5 s |
| Against Potree 1.8.2, iTowns and Giro3D | 5 to 20 times the points, 4 to 20 times less memory per point; slower to its full picture |

Every table, and where it loses: [docs/benchmarks.md](docs/benchmarks.md).

## What it does not do

- It does not read LAS point formats 9 and 10 (waveforms), E57 or PLY. A COPC file is a LAZ file, and is converted like one: its own index is used only for the countries.
- It makes one octree from one file.
- It leaves out the waveforms of formats 4 and 5. It keeps every other field, the flags as LAS 1.4 keeps them in one byte (`classification flags`), and the tests compare all of them with the source, point by point.
- Of more than 10,000 points at exactly the same position, it keeps 10,000. Points at different positions are all kept, except in clouds whose axes have very different steps (see the package's README).
- It needs room in the browser's storage for about twice the LAZ file. The New York clouds take 9 bytes a point.

## Browsers

The tests run in Chrome, and in Firefox 159 and WebKit 27.2, the engine of Safari, as Playwright ships them. `npm run test:safari` opens the demo in Safari 26.5 itself, where it draws with WebGPU. In Safari on an iPhone in the Simulator (iOS 26.5) it works too, with WebGL, because the Simulator gives WebGPU no GPU; a real iPhone has not been tried. Browsers embedded in other applications sometimes cannot start a worker from a worker: `checkSupport()` tells you.

## Contributing

```bash
npm ci
npm run build       # the package, then the demo
npm run preview     # http://localhost:4173
npm run check       # types and unit tests
npm run test:e2e    # real conversions in Chrome, about 25 minutes
```

The compiled modules are in the repository, so the C++ toolchain is needed only to change the converter: Emscripten 7.0.0, then `npm run build:wasm`. What differs from PotreeConverter is listed in [`CHANGES.md`](native/third_party/PotreeConverter/CHANGES.md). More in [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits and licence

[PotreeConverter](https://github.com/potree/PotreeConverter) is by Markus Schütz. This project is not affiliated with Potree. The LAZ decoder is [LASzip](https://github.com/LASzip/LASzip) by rapidlasso, in the version with the Apache licence. The viewer is built on [potree-core](https://github.com/tentone/potree-core) and [three.js](https://threejs.org).

The code of this repository is under the [BSD 2-Clause licence](LICENSE), like PotreeConverter. The licences of everything included are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
