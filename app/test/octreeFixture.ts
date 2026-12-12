import * as THREE from "three";
import type { GeometryNode } from "../src/viewer/nodes/nodeTree.js";

const SIDE = 64;

/** A node of an octree whose root is a cube of 64 at the origin; its name ends with its octant. */
function nodeAt(
  name: string,
  parent: GeometryNode | null,
  numPoints = 1000,
): GeometryNode {
  const octant = Number(name.at(-1));
  const side = parent
    ? (parent.boundingBox.max.x - parent.boundingBox.min.x) / 2
    : SIDE;
  const min = parent
    ? parent.boundingBox.min
        .clone()
        .add(
          new THREE.Vector3(
            octant & 4 ? side : 0,
            octant & 2 ? side : 0,
            octant & 1 ? side : 0,
          ),
        )
    : new THREE.Vector3();
  const node = {
    name,
    level: name.length - 1,
    numPoints,
    parent,
    spacing: side / 32,
    loaded: true,
    children: new Array<GeometryNode | null>(8).fill(null),
    boundingBox: new THREE.Box3(min, min.clone().addScalar(side)),
  } as unknown as GeometryNode;
  if (parent) parent.children[octant] = node;
  return node;
}

/** A random octree, all of it. */
export function octree(
  levels: number,
  random: () => number,
  share = 0.5,
): { readonly root: GeometryNode; readonly all: readonly GeometryNode[] } {
  const root = nodeAt("r", null);
  const all = [root];
  for (const node of all) {
    if (node.level === levels) break;
    for (let octant = 0; octant < 8; octant++)
      if (random() < share) all.push(nodeAt(node.name + octant, node));
  }
  return { root, all };
}
