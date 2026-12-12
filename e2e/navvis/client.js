// A client of a Potree 2.0 cloud written from NavVis's "Point Streaming API Usage Guide" (read 6 December 2026),
// not from this repository's code: metadata.json, then hierarchy.bin, then each node of octree.bin with an HTTP
// Range request, decompressed with Brotli, one attribute block after the other in the order of metadata.json.
// The guide does not say in which order the bytes of a Morton code come; Potree 2.0's own reader does, and is followed.

const RECORD_BYTES = 22;
const [NORMAL, LEAF, PROXY] = [0, 1, 2];
/** "The real byte size of the encoded position attribute is 16 bytes and the size of the rgb attribute is 8 bytes." */
const MORTON_BYTES = { position: 16, rgb: 8 };
const READ = {
  int8: (view, at) => view.getInt8(at),
  uint8: (view, at) => view.getUint8(at),
  int16: (view, at) => view.getInt16(at, true),
  uint16: (view, at) => view.getUint16(at, true),
  int32: (view, at) => view.getInt32(at, true),
  uint32: (view, at) => view.getUint32(at, true),
  int64: (view, at) => Number(view.getBigInt64(at, true)),
  uint64: (view, at) => Number(view.getBigUint64(at, true)),
  float: (view, at) => view.getFloat32(at, true),
  double: (view, at) => view.getFloat64(at, true),
};

/** Reads every node of the cloud whose files `urlOf("cloud/<file>")` addresses. */
export async function readCloud(urlOf) {
  const metadata = await (await get(urlOf("cloud/metadata.json"))).json();
  if (metadata.encoding !== "BROTLI")
    throw new Error(`The guide describes BROTLI, not ${metadata.encoding}`);
  const hierarchy = new DataView(
    await (await get(urlOf("cloud/hierarchy.bin"))).arrayBuffer(),
  );
  const nodes = parseHierarchy(
    hierarchy,
    0,
    metadata.hierarchy.firstChunkSize,
    "r",
  );
  const inflate = await brotli();
  const read = await Promise.all(
    nodes
      .filter((node) => node.points > 0)
      .map(async (node) => {
        const response = await get(urlOf("cloud/octree.bin"), {
          Range: `bytes=${node.offset}-${node.offset + node.size - 1}`,
        });
        if (response.status !== 206)
          throw new Error(
            `Node ${node.name}: status ${response.status} instead of 206`,
          );
        const block = new DataView(
          await inflate.run(new Uint8Array(await response.arrayBuffer())),
        );
        return { ...node, ...decodeNode(block, node.points, metadata) };
      }),
  );
  return { metadata, nodes: read, brotli: inflate.name };
}

async function get(url, headers = {}) {
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response;
}

/** The nodes of one chunk, level by level, following each proxy into the chunk it points to. */
function parseHierarchy(view, start, size, rootName) {
  const names = [rootName];
  const nodes = [];
  for (let at = start; at < start + size; at += RECORD_BYTES) {
    const name = names[(at - start) / RECORD_BYTES];
    const type = view.getUint8(at);
    const childMask = view.getUint8(at + 1);
    const points = view.getUint32(at + 2, true);
    const offset = Number(view.getBigUint64(at + 6, true));
    const bytes = Number(view.getBigUint64(at + 14, true));
    if (type === PROXY) {
      nodes.push(...parseHierarchy(view, offset, bytes, name));
      continue;
    }
    if (type !== NORMAL && type !== LEAF)
      throw new Error(`Node ${name} has type ${type}`);
    for (let child = 0; child < 8; child++)
      if (childMask & (1 << child)) names.push(name + child);
    nodes.push({
      name,
      type,
      points,
      offset,
      size: bytes,
      level: name.length - 1,
    });
  }
  return nodes;
}

/** Splits a decompressed node into its attribute blocks and applies scale and offset. */
function decodeNode(view, points, metadata) {
  const positions = new Float64Array(points * 3);
  const rgb = new Uint16Array(points * 3);
  const intensity = new Uint16Array(points);
  let start = 0;
  for (const attribute of metadata.attributes) {
    const bytes = MORTON_BYTES[attribute.name] ?? attribute.size;
    for (let point = 0; point < points; point++) {
      const at = start + point * bytes;
      if (attribute.name === "position") {
        const [high, low] = [
          demorton(view.getBigUint64(at, true)),
          demorton(view.getBigUint64(at + 8, true)),
        ];
        for (let axis = 0; axis < 3; axis++) {
          positions[point * 3 + axis] =
            (high[axis] * 65536 + low[axis]) * metadata.scale[axis] +
            metadata.offset[axis];
        }
      } else if (attribute.name === "rgb") {
        rgb.set(demorton(view.getBigUint64(at, true)), point * 3);
      } else if (attribute.name === "intensity") {
        intensity[point] = READ[attribute.type](view, at);
      }
    }
    start += points * bytes;
  }
  if (start !== view.byteLength)
    throw new Error(
      `A block of ${points} points has ${view.byteLength} bytes, not ${start}`,
    );
  return { positions, rgb, intensity };
}

/** The three numbers whose bits take turns in a Z-order code: bit i of x, y, z at bits 3i, 3i+1, 3i+2. */
function demorton(code) {
  const out = [0, 0, 0];
  for (let bit = 0; bit < 48; bit++) {
    if ((code >> BigInt(bit)) & 1n) out[bit % 3] += 2 ** Math.floor(bit / 3);
  }
  return out;
}

/** The browser's own Brotli if it has one; else the computer's, which the guide allows ("comes with your operating system"). */
async function brotli() {
  try {
    new DecompressionStream("brotli");
    return {
      name: "DecompressionStream",
      run: (bytes) =>
        new Response(
          new Blob([bytes])
            .stream()
            .pipeThrough(new DecompressionStream("brotli")),
        ).arrayBuffer(),
    };
  } catch {
    return {
      name: "node:zlib through /brotli",
      run: async (bytes) => {
        const body = new Blob([new Uint32Array([bytes.byteLength]), bytes]);
        const out = await (
          await fetch("/brotli", { method: "POST", body })
        ).arrayBuffer();
        return out.slice(4);
      },
    };
  }
}

/** Two views from above, the one in colour, the other in intensity, the highest point winning each pixel. */
export function drawFromAbove(cloud, width = 560, height = 420) {
  const { min, max } = cloud.metadata.boundingBox;
  const scale = Math.min(width / (max[0] - min[0]), height / (max[1] - min[1]));
  const intensityRange = cloud.metadata.attributes.find(
    (attribute) => attribute.name === "intensity",
  );
  const [low, high] = [intensityRange.min[0], intensityRange.max[0]];
  const wide = cloud.nodes.some(({ rgb }) => rgb.some((value) => value > 255));
  const figure = document.createElement("figure");
  figure.style.cssText =
    "display:flex;gap:12px;margin:12px;font:14px system-ui";
  for (const mode of ["rgb", "intensity"]) {
    const canvas = Object.assign(document.createElement("canvas"), {
      width,
      height,
    });
    const context = canvas.getContext("2d");
    const image = context.createImageData(width, height);
    const top = new Float64Array(width * height).fill(-Infinity);
    for (const { positions, rgb, intensity, points } of cloud.nodes) {
      for (let point = 0; point < points; point++) {
        const x = Math.floor((positions[point * 3] - min[0]) * scale);
        const y =
          height - 1 - Math.floor((positions[point * 3 + 1] - min[1]) * scale);
        const pixel = y * width + x;
        if (
          x < 0 ||
          y < 0 ||
          x >= width ||
          y >= height ||
          positions[point * 3 + 2] < top[pixel]
        )
          continue;
        top[pixel] = positions[point * 3 + 2];
        const grey = Math.round(
          (255 * (intensity[point] - low)) / Math.max(1, high - low),
        );
        const colour =
          mode === "rgb"
            ? [0, 1, 2].map((c) =>
                wide ? rgb[point * 3 + c] >> 8 : rgb[point * 3 + c],
              )
            : [grey, grey, grey];
        image.data.set([...colour, 255], pixel * 4);
      }
    }
    context.putImageData(image, 0, 0);
    const caption = Object.assign(document.createElement("figcaption"), {
      textContent: mode,
    });
    const box = document.createElement("div");
    box.append(canvas, caption);
    figure.append(box);
  }
  document.body.replaceChildren(figure);
}
