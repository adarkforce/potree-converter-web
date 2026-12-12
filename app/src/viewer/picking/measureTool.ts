import * as THREE from "three";
import { pastFar } from "../camera/projection.js";
import { InOrder } from "./inOrder.js";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { CLICK_PX, type PointPicker } from "../camera/navigation.js";

const COLOUR = 0xffb020;
/** Around the line and the markers, which would be lost on points of their colour. */
const EDGE_COLOUR = 0x15171b;
const LINE_PX = 3;
const EDGE_PX = 2;
const MARKER_PX = 5;

/** Click two points to see the distance between them. A third click starts over, Escape clears. */
export class MeasureTool {
  private readonly points: THREE.Vector3[] = [];
  private readonly markers: THREE.Group[] = [];
  private readonly disc = new THREE.CircleGeometry(1, 32);
  private readonly fill = new THREE.MeshBasicMaterial({
    color: COLOUR,
    depthTest: false,
    transparent: true,
  });
  private readonly edge = new THREE.MeshBasicMaterial({
    color: EDGE_COLOUR,
    depthTest: false,
    transparent: true,
  });
  private readonly lines = [
    new Line2(
      new LineGeometry(),
      new LineMaterial({
        color: EDGE_COLOUR,
        linewidth: LINE_PX + 2 * EDGE_PX,
        depthTest: false,
        transparent: true,
      }),
    ),
    new Line2(
      new LineGeometry(),
      new LineMaterial({
        color: COLOUR,
        linewidth: LINE_PX,
        depthTest: false,
        transparent: true,
      }),
    ),
  ];
  private readonly label = document.createElement("div");
  private enabled = false;
  /** Counts the times that it has been cleared: an answer from before is of no use. */
  private measurement = 0;
  private down: { x: number; y: number } | null = null;
  /** For the sums of each frame. */
  private readonly scratch = new THREE.Vector3();

  constructor(
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
    private readonly canvas: HTMLElement,
    host: HTMLElement,
    private readonly pick: PointPicker,
    private readonly wake: () => void,
  ) {
    this.lines.forEach((line, order) => {
      line.renderOrder = order;
      line.visible = false;
      line.frustumCulled = false;
      scene.add(line);
    });
    this.label.className = "measure-label";
    this.label.hidden = true;
    host.append(this.label);

    canvas.addEventListener("pointerdown", (event) => {
      this.down =
        event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
    });
    canvas.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.clear();
    });
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.canvas.style.cursor = enabled ? "crosshair" : "";
    if (!enabled) this.clear();
  }

  clear(): void {
    this.measurement++;
    this.startAgain();
  }

  private startAgain(): void {
    this.points.length = 0;
    for (const marker of this.markers) marker.removeFromParent();
    this.markers.length = 0;
    for (const line of this.lines) line.visible = false;
    this.label.hidden = true;
    this.wake();
  }

  /** Once per frame: the markers keep their size on screen and the label follows the line. */
  update(): void {
    const pixelAtOne =
      (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) /
      this.canvas.clientHeight;
    const { scratch } = this;
    for (const marker of this.markers) {
      const depth = -scratch
        .copy(marker.position)
        .applyMatrix4(this.camera.matrixWorldInverse).z;
      marker.scale.setScalar(Math.max(depth, 0) * pixelAtOne);
      marker.quaternion.copy(this.camera.quaternion);
    }
    const [a, b] = this.points;
    if (!a || !b) return;
    const middle = scratch
      .addVectors(a, b)
      .multiplyScalar(0.5)
      .project(this.camera);
    this.label.hidden = pastFar(middle.z, this.camera);
    this.label.style.left = `${((middle.x + 1) / 2) * this.canvas.clientWidth}px`;
    this.label.style.top = `${((1 - middle.y) / 2) * this.canvas.clientHeight}px`;
  }

  private readonly onPointerUp = async (event: PointerEvent): Promise<void> => {
    const { down } = this;
    this.down = null;
    if (
      !this.enabled ||
      !down ||
      Math.hypot(event.clientX - down.x, event.clientY - down.y) > CLICK_PX
    )
      return;
    const { measurement } = this;
    // A click on a large node waits for its exact point, and those after it wait for it.
    await this.clicks.add(this.pick(event.clientX, event.clientY), (point) => {
      if (!point || !this.enabled || measurement !== this.measurement) return;
      if (this.points.length === 2) this.startAgain();
      this.add(point);
    });
  };

  /** The cursor says that a point is being looked for, once that takes long. */
  private readonly clicks = new InOrder((slow) => {
    this.canvas.style.cursor = slow ? "progress" : "";
  });

  private add(point: THREE.Vector3): void {
    const marker = new THREE.Group();
    [
      [this.edge, MARKER_PX + EDGE_PX] as const,
      [this.fill, MARKER_PX] as const,
    ].forEach(([material, radius], order) => {
      const disc = new THREE.Mesh(this.disc, material);
      disc.scale.setScalar(radius);
      disc.renderOrder = this.lines.length + order;
      marker.add(disc);
    });
    marker.position.copy(point);
    this.scene.add(marker);
    this.markers.push(marker);
    this.points.push(point);
    const [a, b] = this.points;
    if (a && b) this.showDistance(a, b);
    this.wake();
  }

  private showDistance(a: THREE.Vector3, b: THREE.Vector3): void {
    for (const line of this.lines) {
      line.geometry.dispose();
      line.geometry = new LineGeometry().setPositions([
        ...a.toArray(),
        ...b.toArray(),
      ]);
      line.visible = true;
    }
    const distance = document.createElement("strong");
    distance.textContent = formatLength(a.distanceTo(b));
    const parts = document.createElement("span");
    parts.textContent = `${formatLength(Math.hypot(b.x - a.x, b.y - a.y))} across, ${formatLength(Math.abs(b.z - a.z))} ${b.z >= a.z ? "up" : "down"}`;
    const unit = document.createElement("span");
    unit.textContent = "in the file's units";
    this.label.replaceChildren(distance, parts, unit);
  }
}

/** In the unit of the file's coordinates, which the octree does not keep. */
function formatLength(value: number): string {
  return value.toFixed(value >= 1000 ? 0 : value >= 10 ? 2 : 3);
}
