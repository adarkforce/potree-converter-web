import { PAGE_POINTS } from "./pagePool.js";

/** Points that one group of the shader works on. */
export const GROUP_POINTS = 128;
export const GROUPS_PER_PAGE = PAGE_POINTS / GROUP_POINTS;
/** In the palette: the gradient, then the classes, then the kinds of return. */
export const GRADIENT_STEPS = 1024;
export const PALETTE_SIZE = GRADIENT_STEPS + 256 + 4;

export const VIEW = /* wgsl */ `
struct View {
  /** From places relative to the camera to the picture. */
  toPicture: mat4x4f,
  /** Of the part of the pixel buffers in use. */
  size: vec2f,
  /** Pixels of something of length 1 at distance 1. */
  scale: f32,
  pointSize: f32,
  leastRadius: f32,
  mostRadius: f32,
  /** 1: each point covers the eight pixels around its own, which the next pass does for all points at once. */
  spread: f32,
  near: f32,
  /** Relative to the camera. */
  lowest: f32,
  perHeight: f32,
  darkest: f32,
  perIntensity: f32,
  mode: u32,
  shade: f32,
  shadeRadius: f32,
  /** Pixels of the buffers for one of the canvas. */
  shrink: f32,
  background: vec4f,
}
@group(0) @binding(0) var<uniform> view: View;`;

/** See drawnTable.ts. */
export const NODE = /* wgsl */ `struct Node { step: vec3f, side: f32, start: vec3f, radius: f32, children: u32, a: u32, b: u32, c: u32 }`;
/** A point's place, in its first two words. */
export const STEPS = /* wgsl */ `fn stepsOf(low: u32, high: u32) -> vec3u {
  return vec3u(low & 0x1fffffu, (low >> 21u) | ((high & 0x3ffu) << 11u), high >> 10u) & vec3u(0x1fffffu);
}`;

/** For shaders that have the table of the nodes as `nodes`. */
export const FINEST_NODE = /* wgsl */ `
${NODE}
${STEPS}

/** The radius at the finest node drawn at this place, and not that of the point's own node: a disc closes the gap to the next point. */
fn radiusAt(node: u32, inBox: vec3f) -> f32 {
  var at = node;
  var half = nodes[node].side * 0.5;
  var rest = inBox;
  for (var level = 0; level < 24; level++) {
    let children = nodes[at].children;
    let high = rest >= vec3f(half);
    let octant = select(0u, 4u, high.x) | select(0u, 2u, high.y) | select(0u, 1u, high.z);
    if (((children >> octant) & 1u) == 0u) { break; }
    at = (children >> 8u) + countOneBits(children & ((1u << octant) - 1u));
    rest -= select(vec3f(0.0), vec3f(half), high);
    half *= 0.5;
  }
  return nodes[at].radius;
}`;

/** How a pixel keeps its point: distance and colour in one 64-bit number, where the GPU can compare those, or else each on its own. */
export type Keeping = "together" | "apart";

const KEPT: Readonly<
  Record<
    Keeping,
    (access: "read" | "read_write", of: (type: string) => string) => string
  >
> = {
  together: (access, of) =>
    `@group(0) @binding(1) var<storage, ${access}> kept: array<${of("vec2u")}>;`,
  apart: (
    access,
    of,
  ) => `@group(0) @binding(1) var<storage, ${access}> distances: array<${of("u32")}>;
@group(0) @binding(2) var<storage, ${access}> colours: array<${of("u32")}>;`,
};
const atomic = (type: string) => `atomic<${type}>`;

/** An entry point that does something with each pixel of each point's disc: `put` has `pixel`, `seen` and COLOUR. */
const forEachPixel = (
  name: string,
  colour: boolean,
  put: string,
) => /* wgsl */ `
@compute @workgroup_size(${GROUP_POINTS})
fn ${name}(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  let seen = look(group, local);
  if (seen.key == 0u) { return; }
  if (seen.radius <= ONE_PIXEL) {
    let x = i32(floor(seen.at.x));
    let y = i32(floor(seen.at.y));
    if (isInside(x, y)) {
      let pixel = pixelAt(x, y);
      ${put.replace("COLOUR", "colourOf(seen)")}
    }
    return;
  }
  ${colour ? "let value = colourOf(seen);" : ""}
  let first = vec2i(max(floor(seen.at - seen.radius), vec2f(0.0)));
  let last = vec2i(min(ceil(seen.at + seen.radius), view.size));
  for (var y = first.y; y < last.y; y++) {
    for (var x = first.x; x < last.x; x++) {
      let off = vec2f(f32(x), f32(y)) + 0.5 - seen.at;
      if (dot(off, off) > seen.radius * seen.radius) { continue; }
      let pixel = pixelAt(x, y);
      ${put.replace("COLOUR", "value")}
    }
  }
}`;

/** The order in which they run over all points. */
export const ENTRIES: Readonly<Record<Keeping, readonly string[]>> = {
  together: ["keepBoth"],
  apart: ["keepNearest", "keepColour"],
};
const ENTRY_CODE: Readonly<Record<Keeping, string>> = {
  together: forEachPixel(
    "keepBoth",
    true,
    "atomicStoreMax(&kept[pixel], vec2u(COLOUR, seen.key));",
  ),
  // Two pipelines may round the last bits of a distance differently. Of several colours the highest stays, whatever the order.
  apart:
    forEachPixel(
      "keepNearest",
      false,
      "if (atomicLoad(&distances[pixel]) < seen.key) { atomicMax(&distances[pixel], seen.key); }",
    ) +
    forEachPixel(
      "keepColour",
      true,
      "if (seen.key + 2u >= atomicLoad(&distances[pixel])) { atomicMax(&colours[pixel], COLOUR); }",
    ),
};

/**
 * Each pixel keeps the nearest point: its distance and its colour. Where the GPU
 * cannot compare 64 bits at once, there are two passes over the same points: the
 * first keeps the nearest distance, the second the colour of the point that has it.
 * Distances are kept as 0x7f800000 less their bits: larger is nearer, and 0 is nothing.
 */
export const pointsShader = (
  stride: number,
  keeping: Keeping,
) => /* wgsl */ `${keeping === "together" ? "enable atomic_vec2u_min_max;" : ""}
${VIEW}
${KEPT[keeping]("read_write", atomic)}
@group(0) @binding(3) var<storage, read> nodes: array<Node>;
/** The corner of each node's points, relative to the camera. */
@group(0) @binding(4) var<storage, read> corners: array<vec4f>;
@group(0) @binding(5) var<storage, read> palette: array<u32>;
@group(1) @binding(0) var<storage, read> points: array<u32>;
/** For each page drawn: its node, and where it is with how many points it has. */
@group(1) @binding(1) var<storage, read> pages: array<vec2u>;

const NONE = 0x7f800000u;
/** A disc of this radius is drawn as the pixel that its middle is in. */
const ONE_PIXEL = 0.8;

${FINEST_NODE}
struct Seen { at: vec2f, key: u32, radius: f32, place: vec3f, word: u32 }

fn look(group: vec3u, local: u32) -> Seen {
  var seen = Seen();
  let page = pages[group.y];
  let i = group.x * ${GROUP_POINTS}u + local;
  if (i >= (page.y >> 16u)) { return seen; }
  let word = ((page.y & 0xffffu) * ${PAGE_POINTS}u + i) * ${stride}u;
  let node = page.x;
  let inNode = vec3f(stepsOf(points[word], points[word + 1u])) * nodes[node].step;
  let place = corners[node].xyz + inNode;
  let clip = view.toPicture * vec4f(place, 1.0);
  if (clip.w <= view.near) { return seen; }
  seen.at = (vec2f(clip.x, -clip.y) / clip.w * 0.5 + 0.5) * view.size;
  let pixels = view.pointSize * view.scale / clip.w;
  var radius = nodes[node].radius * pixels;
  if (radius > view.leastRadius) { radius = radiusAt(node, inNode + nodes[node].start) * pixels; }
  radius = clamp(radius, view.leastRadius, view.mostRadius);
  // The next pass widens everything by a pixel.
  seen.radius = radius - view.spread;
  if (any(seen.at < vec2f(-seen.radius)) || any(seen.at >= view.size + seen.radius)) { return seen; }
  seen.key = NONE - bitcast<u32>(clip.w);
  seen.place = place;
  seen.word = word;
  return seen;
}

fn pixelAt(x: i32, y: i32) -> u32 { return u32(y) * u32(view.size.x) + u32(x); }
fn isInside(x: i32, y: i32) -> bool { return x >= 0 && y >= 0 && x < i32(view.size.x) && y < i32(view.size.y); }

fn colourOf(seen: Seen) -> u32 {
  let other = points[seen.word + 2u];
  switch (view.mode) {
    case 0u: { return ${stride === 4 ? "points[seen.word + 3u] | 0xff000000u" : "0xffffffffu"}; }
    case 1u: { return palette[u32(clamp((seen.place.z - view.lowest) * view.perHeight, 0.0, 1.0) * ${GRADIENT_STEPS - 1}.0)]; }
    case 2u: { return palette[u32(clamp((f32(other & 0xffffu) - view.darkest) * view.perIntensity, 0.0, 1.0) * ${GRADIENT_STEPS - 1}.0)]; }
    case 3u: { return palette[${GRADIENT_STEPS}u + ((other >> 16u) & 0xffu)]; }
    default: {
      let number = (other >> 24u) & 0xfu;
      let total = other >> 28u;
      return palette[${GRADIENT_STEPS + 256}u + select(select(select(2u, 3u, number == total), 1u, number == 1u), 0u, total == 1u)];
    }
  }
}
${ENTRY_CODE[keeping]}`;

/** Each pixel takes the nearest point of those around it, as if every point had been drawn three pixels wide: one look for each pixel, and not nine writes for each point. */
export const spreadShader = (keeping: Keeping) => /* wgsl */ `${VIEW}
${KEPT[keeping]("read", (type) => type)}
/** The distance as a logarithm, 0 for nothing, and the colour. */
@group(0) @binding(3) var<storage, read_write> picture: array<vec2u>;

${
  keeping === "together"
    ? `fn distanceAt(pixel: u32) -> u32 { return kept[pixel].y; }
fn colourAt(pixel: u32) -> u32 { return kept[pixel].x; }`
    : `fn distanceAt(pixel: u32) -> u32 { return distances[pixel]; }
fn colourAt(pixel: u32) -> u32 { return colours[pixel]; }`
}

@compute @workgroup_size(8, 8)
fn spread(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(view.size);
  if (i32(id.x) >= size.x || i32(id.y) >= size.y) { return; }
  let width = u32(size.x);
  let pixel = id.y * width + id.x;
  var nearest = distanceAt(pixel);
  var source = pixel;
  if (view.spread > 0.0) {
    for (var y = max(0, i32(id.y) - 1); y <= min(size.y - 1, i32(id.y) + 1); y++) {
      for (var x = max(0, i32(id.x) - 1); x <= min(size.x - 1, i32(id.x) + 1); x++) {
        let other = u32(y) * width + u32(x);
        let distance = distanceAt(other);
        if (distance > nearest) { nearest = distance; source = other; }
      }
    }
  }
  picture[pixel] = select(vec2u(0u), vec2u(bitcast<u32>(log2(bitcast<f32>(0x7f800000u - nearest)) + 200.0), colourAt(source)), nearest > 0u);
}`;

/** Eye-dome lighting, as potree-core has it: a pixel is darker the farther it is behind those around it. */
export const SHADE_SHADER = /* wgsl */ `${VIEW}
@group(0) @binding(1) var<storage, read> picture: array<vec2u>;

@vertex
fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

fn depthAt(at: vec2i) -> f32 {
  let size = vec2i(view.size);
  if (any(at < vec2i(0)) || any(at >= size)) { return 0.0; }
  return bitcast<f32>(picture[u32(at.y) * u32(size.x) + u32(at.x)].x);
}

@fragment
fn shade(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let size = vec2i(view.size);
  let at = min(vec2i(position.xy * view.shrink), size - 1);
  let here = picture[u32(at.y) * u32(size.x) + u32(at.x)];
  if (here.x == 0u) { return view.background; }
  let depth = bitcast<f32>(here.x);
  var behind = 0.0;
  if (view.shade > 0.0) {
    for (var i = 0; i < 8; i++) {
      let angle = f32(i) * 0.7853981633974483;
      let other = depthAt(at + vec2i(round(vec2f(cos(angle), sin(angle)) * view.shadeRadius)));
      if (other != 0.0) { behind += max(0.0, depth - other); }
    }
  }
  return vec4f(unpack4x8unorm(here.y).rgb * exp(-behind / 8.0 * view.shade * 300.0), 1.0);
}`;
