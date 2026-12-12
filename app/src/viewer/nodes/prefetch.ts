import * as THREE from "three";
import type { GeometryNode, NodeTree } from "./nodeTree.js";
import { frustumOf } from "../camera/projection.js";

type Seen = { readonly node: GeometryNode; readonly pixels: number };
export type Needs = {
  readonly points: number;
  readonly nodes: number;
  readonly leastPixels: number;
  /** Half the picture's height. */
  readonly half: number;
};

/**
 * The nodes that a view will need, the largest on screen first, as far as they
 * are known. potree-core can only tell for the view that it draws.
 */
export function nodesFor(
  camera: THREE.PerspectiveCamera,
  tree: NodeTree,
  cloud: THREE.Object3D,
  needs: Needs,
): GeometryNode[] {
  const frustum = frustumOf(camera, cloud, new THREE.Frustum());
  const from = cloud.worldToLocal(camera.position.clone());
  const scale = needs.half / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const sphere = new THREE.Sphere();
  const see = (node: GeometryNode): Seen => {
    const { center, radius } = node.boundingBox.getBoundingSphere(sphere);
    const distance = center.distanceTo(from);
    return {
      node,
      pixels: distance < radius ? Infinity : (radius / distance) * scale,
    };
  };
  const found: GeometryNode[] = [];
  const next = [see(tree.root)];
  let points = 0;
  while (next.length > 0 && found.length < needs.nodes) {
    const largest = takeLargest(next);
    points += largest.node.numPoints;
    if (points > needs.points) break;
    found.push(largest.node);
    for (const child of largest.node.children) {
      if (child === null || !frustum.intersectsBox(child.boundingBox)) continue;
      const seen = see(child);
      if (seen.pixels >= needs.leastPixels) add(next, seen);
    }
  }
  return found;
}

/** A binary heap, the largest first: this runs in every frame of a flight, with up to some thousand nodes. */
function add(heap: Seen[], seen: Seen): void {
  let at = heap.push(seen) - 1;
  for (
    let above = (at - 1) >> 1;
    at > 0 && heap[above]!.pixels < seen.pixels;
    above = (at - 1) >> 1
  ) {
    heap[at] = heap[above]!;
    at = above;
  }
  heap[at] = seen;
}

function takeLargest(heap: Seen[]): Seen {
  const largest = heap[0]!;
  const last = heap.pop()!;
  if (heap.length === 0) return largest;
  let at = 0;
  for (;;) {
    const left = 2 * at + 1;
    const below =
      (heap[left + 1]?.pixels ?? -1) > (heap[left]?.pixels ?? -1)
        ? left + 1
        : left;
    if (below >= heap.length || heap[below]!.pixels <= last.pixels) break;
    heap[at] = heap[below]!;
    at = below;
  }
  heap[at] = last;
  return largest;
}
