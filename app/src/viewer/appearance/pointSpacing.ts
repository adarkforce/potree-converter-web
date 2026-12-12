import type { PointCloudMaterial, PointCloudOctree } from "potree-core";
import type { Packed } from "../../points/decoder.js";
import type { GeometryNode } from "../nodes/nodeTree.js";
import { coverOf, type Cover } from "./surfaceDensity.js";

type Node = PointCloudOctree["visibleNodes"][number];
/** What this file changes in potree-core's material. */
type Inside = {
  updateShaderSource(): void;
  updateVisibilityTextureData(nodes: Node[]): void;
  visibleNodesTexture: { image: { data: Uint8Array } } | undefined;
};
type Measured = { readonly radius: number; readonly cover: Cover };

/** A disc this many times as wide as the distance between points covers the gaps, also between the lines of a scan. */
const DIAMETER = 1.85;
/** A few points say little about their distance: the node above counts as much as this many. */
const POINTS_TO_TRUST = 16;
/** How a level's correction is stored in a byte: steps of 1/32, from -5 to almost 3. */
const STEPS = 32;
const ZERO = 160;

/**
 * Sizes the points by how far apart they are. potree-core goes by the level of
 * the octree, as if each had points twice as close as the one above. That holds
 * while there are more points to add: a last node has whatever is left, so its
 * points would be drawn too small or far too large.
 */
export class PointSpacing {
  /** Of the discs at the places where this node is the finest one drawn, in the scene, at size 1. */
  readonly radii = new Map<string, number>();
  /** The largest of a node's own radius and those of the drawn nodes below it. */
  readonly largest = new Map<string, number>();
  private readonly measured = new WeakMap<object, Measured>();
  private drawn: ReadonlySet<Node> = new Set();

  constructor(private readonly cloud: PointCloudOctree) {
    const { material } = cloud;
    const inside = material as unknown as Inside;
    const updateShader = inside.updateShaderSource.bind(material);
    const updateTexture = inside.updateVisibilityTextureData.bind(material);
    inside.updateShaderSource = () => {
      updateShader();
      material.vertexShader = withCorrection(material.vertexShader);
    };
    inside.updateVisibilityTextureData = (nodes) => {
      // Most frames draw the nodes of the one before, from somewhere else.
      if (
        nodes.length === this.drawn.size &&
        nodes.every((node) => this.drawn.has(node))
      )
        return;
      this.drawn = new Set(nodes);
      updateTexture(nodes); // sorts them, parents first
      this.update(nodes, inside.visibleNodesTexture?.image.data);
    };
    inside.updateShaderSource();
  }

  radiusOf(node: GeometryNode): number {
    return this.measured.get(node.geometry!)?.radius ?? 0;
  }

  /** For WebGL. `nodes`: parents first. */
  private update(
    nodes: readonly Node[],
    texture: Uint8Array | undefined,
  ): void {
    const { spacing } = this.cloud.pcoGeometry;
    this.radii.clear();
    this.largest.clear();
    nodes.forEach((node, index) => {
      const { radius } = this.measured.get(node.sceneNode.geometry)!;
      this.radii.set(node.name, radius);
      // The shader's radius is 2 * spacing / 2 ** level.
      const correction = Math.log2((2 * spacing) / radius) - node.level;
      if (texture)
        texture[index * 4 + 3] = Math.min(
          255,
          Math.max(0, Math.round(correction * STEPS + ZERO)),
        );
    });
    for (const { name } of nodes.toReversed()) {
      const radius = Math.max(
        this.radii.get(name)!,
        this.largest.get(name) ?? 0,
      );
      this.largest.set(name, radius);
      const parent = name.slice(0, -1);
      if (this.radii.has(parent))
        this.largest.set(
          parent,
          Math.max(radius, this.largest.get(parent) ?? 0),
        );
    }
  }

  /** For a node that has just arrived, after the one above it. */
  add(node: GeometryNode, pieces: readonly Packed[]): void {
    const { geometry, boundingBox, name, level, parent } = node;
    const around = parent?.geometry
      ? this.measured.get(parent.geometry)
      : undefined;
    const cover = coverOf(pieces, around?.cover, Number(name.at(-1)));
    const side = boundingBox.max.x - boundingBox.min.x;
    const alone =
      cover.density > 0
        ? ((DIAMETER / 2) * side) / Math.sqrt(cover.density)
        : (2 * this.cloud.pcoGeometry.spacing) / 2 ** level;
    const count = cover.points + cover.pointsAbove;
    const trust = around ? count / (count + POINTS_TO_TRUST) : 1;
    const radius = alone ** trust * (around?.radius ?? 1) ** (1 - trust);
    this.measured.set(geometry!, { radius, cover });
    node.measured = radius / (DIAMETER / 2);
  }
}

/** The end of the shader's walk down the octree: `value` is the texel of the finest node drawn at the point's place. */
const LEVEL_FOUND =
  /(iOffset \+= advance;\s*depth\+\+;\s*\} else \{\s*return depth)(;)/;

function withCorrection(shader: PointCloudMaterial["vertexShader"]): string {
  if (!LEVEL_FOUND.test(shader))
    throw new Error(
      "potree-core's shader has changed: pointSpacing.ts does not fit it any more.",
    );
  return shader.replace(
    LEVEL_FOUND,
    `$1 + (value.a * 255.0 - ${ZERO}.0) / ${STEPS}.0$2`,
  );
}
