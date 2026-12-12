import * as THREE from "three";
import { withinDepth } from "../camera/projection.js";
import { mainRange, type Range } from "../cloudOverview.js";
import type { DrawnNode } from "../backends/drawing.js";
import { pointsForEach } from "../nodes/nodeGeometry.js";

/** In a wider cloud the heights of one place are a small part of all, and would look alike. */
const WIDE = 20_000;
const SAMPLE = 20_000;
/** Towers, and a few hills in a flat country, all get the last colour, so that the rest is told apart. */
const SHOWN_APART: Range = [0.01, 0.975];
const EVERY_MS = 250;
/** In which the colours go two thirds of the way. */
const PACE_MS = 300;
/** The least heights to spread the colours over: flat land stays flat. */
const LEAST_METRES = 10;
/** Of one look. The sample is rounded up for each node. */
const found = new Float32Array(SAMPLE * 2);
const view = new THREE.Matrix4();
const point = new THREE.Vector3();

/** The heights that the colours stand for, which in a wide cloud are those of the points in the picture. */
export class HeightsInView {
  private aim: Range | null = null;
  private now: Range | null = null;
  private measuredAt = -Infinity;
  private steppedAt = 0;

  static isFor(extent: THREE.Box3): boolean {
    const size = extent.getSize(new THREE.Vector3());
    return Math.max(size.x, size.y) > WIDE;
  }

  /** Where the colours are going. */
  get range(): Range | null {
    return this.aim;
  }

  /** The range to draw with, and whether it is still on its way. */
  update(
    drawn: readonly DrawnNode[],
    camera: THREE.Camera,
    time: number,
  ): { readonly range: Range; readonly changing: boolean } | null {
    if (time - this.measuredAt >= EVERY_MS) {
      this.measuredAt = time;
      this.aim = heightsIn(drawn, camera) ?? this.aim;
    }
    if (!this.aim) return null;
    const part = 1 - Math.exp(-Math.min(100, time - this.steppedAt) / PACE_MS);
    this.steppedAt = time;
    const [from, to] = [this.now ?? this.aim, this.aim];
    const near = (to[1] - to[0]) / 500;
    const changing =
      Math.abs(to[0] - from[0]) > near || Math.abs(to[1] - from[1]) > near;
    this.now = changing
      ? [from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part]
      : to;
    return { range: this.now, changing };
  }
}

/** The heights of the points in the picture, from a sample of the drawn nodes. */
function heightsIn(
  drawn: readonly DrawnNode[],
  camera: THREE.Camera,
): Range | null {
  const wanted =
    drawn.reduce((sum, { numPoints }) => sum + numPoints, 0) / SAMPLE;
  view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  let count = 0;
  for (const { sceneNode } of drawn) {
    const positions = sceneNode.geometry.getAttribute("position");
    const step = Math.max(
      1,
      Math.ceil(wanted / pointsForEach(sceneNode.geometry)),
    );
    for (let i = 0; i < positions.count; i += step) {
      const { z } = point
        .fromBufferAttribute(positions as THREE.BufferAttribute, i)
        .applyMatrix4(sceneNode.matrixWorld);
      point.applyMatrix4(view);
      if (
        Math.abs(point.x) <= 1 &&
        Math.abs(point.y) <= 1 &&
        withinDepth(point.z, camera) &&
        count < found.length
      )
        found[count++] = z;
    }
  }
  if (count < 100) return null;
  const [low, high] = mainRange(found.subarray(0, count), SHOWN_APART);
  return [low, Math.max(high, low + LEAST_METRES)];
}
