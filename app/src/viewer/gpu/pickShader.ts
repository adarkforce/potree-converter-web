import { PAGE_POINTS } from "./pagePool.js";
import { FINEST_NODE, GROUP_POINTS } from "./shaders.js";

/** What the last pass leaves for the page: whether there is a point, its node, and its place in steps. */
export const PICKED_WORDS = 6;

/**
 * Finds the point that a click means, among all that are drawn: the one closest
 * to the ray on the nearest surface that it meets. Three passes over the same
 * points, each with what the one before has found.
 */
export const pickShader = (stride: number) => /* wgsl */ `
struct Ray {
  direction: vec3f,
  /** At distance 1, as all radii here: how far from the ray a point may be, whatever its size. */
  tolerance: f32,
  pointSize: f32,
  leastRadius: f32,
  mostRadius: f32,
  /** Points so many radii behind the nearest one belong to the same surface. */
  sameSurface: f32,
}
struct Picked {
  found: atomic<u32>,
  node: u32,
  low: u32,
  high: u32,
  /** Both as bits, which have the same order as the numbers. */
  nearest: atomic<u32>,
  closest: atomic<u32>,
}
@group(0) @binding(0) var<uniform> ray: Ray;
@group(0) @binding(1) var<storage, read> nodes: array<Node>;
@group(0) @binding(2) var<storage, read> corners: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> picked: Picked;
@group(1) @binding(0) var<storage, read> points: array<u32>;
@group(1) @binding(1) var<storage, read> pages: array<vec2u>;
${FINEST_NODE}

struct Met { depth: f32, radius: f32, off: f32, node: u32, word: u32 }

/** depth 0: the ray does not meet this point's disc. */
fn meet(group: vec3u, local: u32) -> Met {
  var met = Met();
  let page = pages[group.y];
  let i = group.x * ${GROUP_POINTS}u + local;
  if (i >= (page.y >> 16u)) { return met; }
  let word = ((page.y & 0xffffu) * ${PAGE_POINTS}u + i) * ${stride}u;
  let node = page.x;
  let inNode = vec3f(stepsOf(points[word], points[word + 1u])) * nodes[node].step;
  let place = corners[node].xyz + inNode;
  let depth = dot(place, ray.direction);
  if (depth <= 0.0) { return met; }
  // Not from the lengths, whose difference would be lost far away.
  let off = length(place - ray.direction * depth);
  let least = max(ray.tolerance, ray.leastRadius) * depth;
  if (off > max(ray.mostRadius * depth, least)) { return met; }
  let size = ray.pointSize * radiusAt(node, inNode + nodes[node].start);
  let radius = max(ray.tolerance * depth, clamp(size, ray.leastRadius * depth, ray.mostRadius * depth));
  if (off > radius) { return met; }
  return Met(depth, radius, off / depth, node, word);
}

@compute @workgroup_size(${GROUP_POINTS})
fn findNearest(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  let met = meet(group, local);
  if (met.depth > 0.0) { atomicMin(&picked.nearest, bitcast<u32>(met.depth)); }
}

fn isOnSurface(met: Met) -> bool {
  return met.depth > 0.0 && met.depth <= bitcast<f32>(atomicLoad(&picked.nearest)) + ray.sameSurface * met.radius;
}

@compute @workgroup_size(${GROUP_POINTS})
fn findClosest(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  let met = meet(group, local);
  if (isOnSurface(met)) { atomicMin(&picked.closest, bitcast<u32>(met.off)); }
}

/** Pipelines may round the last bits differently. */
@compute @workgroup_size(${GROUP_POINTS})
fn take(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  let met = meet(group, local);
  if (!isOnSurface(met) || bitcast<u32>(met.off) > atomicLoad(&picked.closest) + 4u) { return; }
  if (atomicAdd(&picked.found, 1u) > 0u) { return; }
  picked.node = met.node;
  picked.low = points[met.word];
  picked.high = points[met.word + 1u];
}`;
