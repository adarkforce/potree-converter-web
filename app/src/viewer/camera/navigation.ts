import * as THREE from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { flightBetween } from "./flight.js";
import type { Stand } from "./framing.js";

/** The point of the cloud under the cursor, or null. With WebGPU the answer comes a frame or two later. */
export type PointPicker = (
  clientX: number,
  clientY: number,
) => Promise<THREE.Vector3 | null>;
type Place = { readonly x: number; readonly y: number };

const ROTATE_PER_PIXEL = 0.0055;
/** Keeps the camera from looking exactly up or down, where "up" is undefined. */
const MIN_POLAR = 0.02;
const PICK_INTERVAL_MS = 90;
/** A press that moves further than this is a drag; less is a click, as Cesium's `clickPixelTolerance`. */
export const CLICK_PX = 5;
/** A GPU that is busy may take longer to say what is under the cursor. The hand does not wait for it. */
const PATIENCE_MS = 150;
/** While the wheel turns, the depth found last still holds. After a pause it is another place. */
const SAME_TURN_MS = 250;
/** One notch of the wheel moves the camera in one frame, and is a movement this long. */
const FIRST_NOTCH_MS = 120;
/** Of a turn, between two notches, at most: a wheel turned slower is looked at between them. */
const WHEEL_MOTION_MS = 160;
const SECONDS_TO_FLY_ONE_RADIUS = 1.6;
/** How many times as far as the nearest point the place to fly to may be. Beyond, it says nothing about the speed. */
const FAR_AHEAD = 4;
const FAST = 4;
const FOCUS_MS = 220;
const FOCUS_CLOSER = 0.6;
/** A longer way is flown, so that one sees where it leads: 2 is a zoom by 16. */
const SHORT_WAY = 2;
const FLY_KEYS = new Set(["w", "a", "s", "d", "q", "e"]);
const ORBIT_KEYS = new Set(["arrowleft", "arrowright", "arrowup", "arrowdown"]);
const RADIANS_PER_SECOND = 1.2;

export type Surroundings = {
  readonly pick: PointPicker;
  /**
   * Coarser, on the page's thread: what is taken when `pick` is late. The ray is fixed when it is asked, the search runs only if
   * the returned function is called. Null when there is no such thing.
   */
  readonly samplesAt: (
    clientX: number,
    clientY: number,
  ) => (() => THREE.Vector3 | null) | null;
  /** Whether anything of the cloud can be under the cursor. */
  readonly isOverCloud: (clientX: number, clientY: number) => boolean;
  /** About how far the nearest point is, or Infinity. */
  readonly clearance: () => number;
  readonly wake: () => void;
};

type Move = {
  readonly start: number;
  readonly milliseconds: number;
  readonly flownTo: Stand | null;
  at(part: number): Stand;
};

/**
 * Orbits around the point under the cursor, zooms towards it, flies with the
 * keyboard. OrbitControls keeps panning, zooming and damping; its target always
 * stays on the camera's line of sight, so the view never jumps.
 */
export class Navigation {
  focusOnDoubleClick = true;
  /** For measuring: a press turns the view only once it has become a drag, so that a click is where it was aimed. */
  holdsClicks = false;
  private readonly click = new ClickHold();
  private readonly pivot = new THREE.Vector3();
  private readonly marker = new THREE.Mesh(
    new THREE.SphereGeometry(1, 16, 12),
    new THREE.MeshBasicMaterial({
      color: 0xffb020,
      depthTest: false,
      transparent: true,
      opacity: 0.9,
    }),
  );
  private readonly pointers = new Set<number>();
  private readonly keys = new Set<string>();
  private orbiting = false;
  /** Counts the drags: an answer for one that is over is of no use. */
  private drag = 0;
  /** A drag whose point is not known yet: the view turns when it is. */
  private waitsForPivot = false;
  private last: Place = { x: 0, y: 0 };
  private pointer: Place = { x: 0, y: 0 };
  private lastWheelPick = -Infinity;
  private readonly wheel = new WheelTurn();
  /** Turns of the wheel that wait for the depth to zoom to. Null: none has to. */
  private heldWheel: WheelEvent[] | null = null;
  /** The same for a hand that pans, or two fingers: what they have done since they took hold of the picture. */
  private heldDrag: PointerEvent[] | null = null;
  /** What was held goes to OrbitControls now. */
  private sending = false;
  private lastUpdate = performance.now();
  private move: Move | null = null;
  private jumped = 0;
  /** Of the controls, before their update in this frame. */
  private readonly targetBefore = new THREE.Vector3();
  private readonly rotationBefore = new THREE.Quaternion();
  /** Reused by the keyboard's flight, which runs in every frame. */
  private readonly flight = {
    direction: new THREE.Vector3(),
    forward: new THREE.Vector3(),
    right: new THREE.Vector3(),
  } as const;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly controls: OrbitControls,
    private readonly canvas: HTMLElement,
    scene: THREE.Scene,
    private readonly around: Surroundings,
  ) {
    controls.enableRotate = false;
    controls.zoomToCursor = true;
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.addEventListener("change", around.wake);
    this.marker.renderOrder = 1;
    this.marker.visible = false;
    scene.add(this.marker);

    // OrbitControls lets go of a finger that may have left long ago, when its last movements were held.
    canvas.releasePointerCapture = (id) => {
      if (canvas.hasPointerCapture(id))
        HTMLElement.prototype.releasePointerCapture.call(canvas, id);
    };
    canvas.addEventListener("pointerdown", () => this.sendHeld(), {
      capture: true,
    });
    for (const type of ["pointermove", "pointerup", "pointercancel"] as const)
      window.addEventListener(type, this.holdDrag, { capture: true });
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerUp);
    canvas.addEventListener("dblclick", this.onDoubleClick);
    // Before OrbitControls handles the same event: it zooms towards its target's depth.
    canvas.addEventListener("wheel", this.onWheel, {
      capture: true,
      passive: false,
    });
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", (event) =>
      this.keys.delete(event.key.toLowerCase()),
    );
    window.addEventListener("blur", () => this.keys.clear());
  }

  /** How many times the camera has been put somewhere at once, without moving there. */
  get jumps(): number {
    return this.jumped;
  }

  /** Where a flight that is under way ends. */
  get destination(): Stand | null {
    return this.move?.flownTo ?? null;
  }

  /** Once per frame, before the controls' own update. Returns whether the camera is being moved. */
  update(now: number): boolean {
    const seconds = Math.min((now - this.lastUpdate) / 1000, 0.1);
    this.lastUpdate = now;
    const moving =
      this.advanceMove(now) ||
      [this.fly(seconds), this.orbitWithKeys(seconds)].includes(true);
    if (this.marker.visible)
      this.marker.scale.setScalar(
        this.camera.position.distanceTo(this.marker.position) * 0.006,
      );
    this.targetBefore.copy(this.controls.target);
    this.rotationBefore.copy(this.camera.quaternion);
    return moving;
  }

  /** Once per frame, after the controls' own update. `least`, `leastAngle`: the shortest step and turn that can be seen. */
  settle(least: number, leastAngle: number): void {
    endUnseenTail(
      this.controls,
      this.targetBefore,
      this.rotationBefore,
      least,
      leastAngle,
    );
  }

  /** The wheel turns: the camera moves in the frames of its notches only, and the movement is the whole turn. */
  isWheeling(now: number): boolean {
    return this.heldWheel !== null || this.wheel.moves(now);
  }

  /** Looks at `target` from `position`: after a short move, a flight when it is far, or at once. */
  goTo(
    target: THREE.Vector3,
    position: THREE.Vector3,
    animated: boolean,
  ): void {
    if (!animated || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      this.move = null;
      this.jumped++;
      this.controls.target.copy(target);
      this.camera.position.copy(position);
      // Not left to the controls' next update: an orbit going on right now starts from where the camera looks.
      this.camera.lookAt(target);
      this.camera.updateMatrixWorld();
    } else {
      const from = {
        target: this.controls.target.clone(),
        position: this.camera.position.clone(),
      };
      const to = { target: target.clone(), position: position.clone() };
      const flight = flightBetween(from, to);
      this.move = {
        start: performance.now(),
        ...(flight.length > SHORT_WAY
          ? { ...flight, flownTo: to }
          : shortMove(from, to)),
      };
    }
    this.around.wake();
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.pointers.add(event.pointerId);
    this.move = null;
    // A second finger pans and zooms, which is OrbitControls' part.
    this.orbiting =
      this.pointers.size === 1 &&
      event.button === 0 &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey;
    this.waitsForPivot = this.orbiting;
    this.heldDrag = this.orbiting ? null : [];
    this.marker.visible = false;
    this.last = this.pointer = { x: event.clientX, y: event.clientY };
    this.click.press(this.pointer, this.holdsClicks);
    this.around.wake();
    void this.beginDrag(++this.drag, this.orbiting);
  };

  private async beginDrag(drag: number, orbiting: boolean): Promise<void> {
    const point = await this.pickSoon(this.last);
    if (drag !== this.drag) return;
    this.around.wake();
    if (!orbiting) {
      // What is taken hold of then stays under the cursor.
      if (point) this.moveTargetToDepthOf(point);
      this.sendHeld();
      return;
    }
    this.pivot.copy(point ?? this.controls.target);
    this.marker.position.copy(this.pivot);
    this.marker.visible = this.orbiting;
    this.waitsForPivot = false;
    if (this.click.lets(this.pointer)) this.turnTo(this.pointer);
  }

  /** What the GPU says is under the cursor; if it says it late, where the samples have it, rather than nowhere. */
  private pickSoon({ x, y }: Place): Promise<THREE.Vector3 | null> {
    const asked = this.around.pick(x, y);
    return pickWithin(asked, PATIENCE_MS, this.around.samplesAt(x, y));
  }

  private readonly holdDrag = (event: PointerEvent): void => {
    if (this.sending || !this.heldDrag || !this.pointers.has(event.pointerId))
      return;
    event.stopImmediatePropagation();
    this.heldDrag.push(event);
  };

  /** In the order in which it happened, as if it happened now. */
  private sendHeld(): void {
    const events = [...(this.heldWheel ?? []), ...(this.heldDrag ?? [])];
    this.heldWheel = this.heldDrag = null;
    this.sending = true;
    for (const event of events)
      this.canvas.dispatchEvent(
        event instanceof WheelEvent
          ? new WheelEvent("wheel", event)
          : new PointerEvent(event.type, event),
      );
    this.sending = false;
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.orbiting) return;
    this.pointer = { x: event.clientX, y: event.clientY };
    if (!this.waitsForPivot && this.click.lets(this.pointer))
      this.turnTo(this.pointer);
  };

  private turnTo(place: Place): void {
    const yaw = (this.last.x - place.x) * ROTATE_PER_PIXEL;
    const pitch = (this.last.y - place.y) * ROTATE_PER_PIXEL;
    this.last = place;
    if (yaw !== 0 || pitch !== 0) this.orbit(yaw, pitch);
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    this.pointers.delete(event.pointerId);
    this.orbiting = false;
    this.marker.visible = false;
    this.around.wake();
  };

  private orbit(yaw: number, pitch: number): void {
    const { up } = this.camera;
    const forward = this.camera.getWorldDirection(new THREE.Vector3());
    const right = new THREE.Vector3().crossVectors(forward, up).normalize();
    const polar = forward.angleTo(up);
    const allowedPitch =
      polar -
      THREE.MathUtils.clamp(polar - pitch, MIN_POLAR, Math.PI - MIN_POLAR);
    const rotation = new THREE.Quaternion()
      .setFromAxisAngle(up, yaw)
      .multiply(new THREE.Quaternion().setFromAxisAngle(right, allowedPitch));

    this.camera.position
      .sub(this.pivot)
      .applyQuaternion(rotation)
      .add(this.pivot);
    this.camera.quaternion.premultiply(rotation);
    this.camera.updateMatrixWorld();
    this.moveTargetToDepthOf(this.pivot);
    this.around.wake();
  }

  /** Slides the controls' target along the line of sight, which changes nothing on screen. */
  private moveTargetToDepthOf(point: THREE.Vector3): void {
    const forward = this.camera.getWorldDirection(new THREE.Vector3());
    const depth = Math.max(
      point.clone().sub(this.camera.position).dot(forward),
      this.controls.minDistance * 2,
    );
    this.controls.target
      .copy(this.camera.position)
      .addScaledVector(forward, depth);
  }

  private readonly onWheel = (event: WheelEvent): void => {
    if (this.sending) return;
    this.move = null;
    this.around.wake();
    const now = performance.now();
    const isNewTurn = this.wheel.notch(now);
    if (isNewTurn || this.heldWheel) {
      // OrbitControls gets it when it is known how far to go. The page must not scroll or zoom in the meantime.
      event.preventDefault();
      event.stopImmediatePropagation();
      (this.heldWheel ??= []).push(event);
    }
    if (now - this.lastWheelPick < PICK_INTERVAL_MS && !isNewTurn) return;
    this.lastWheelPick = now;
    void this.aimWheelAt({ x: event.clientX, y: event.clientY });
  };

  private async aimWheelAt(place: Place): Promise<void> {
    const { drag } = this;
    const point = await this.pickSoon(place);
    if (drag !== this.drag) return; // a hand has taken over
    if (point) this.moveTargetToDepthOf(point);
    // Beside the cloud there is nothing to zoom to: go to the middle of the picture instead of out into the void.
    this.controls.zoomToCursor =
      point !== null || this.around.isOverCloud(place.x, place.y);
    this.sendHeld();
  }

  private readonly onDoubleClick = async (event: MouseEvent): Promise<void> => {
    const { drag } = this;
    const lastWheel = this.wheel.lastNotch;
    const point = this.focusOnDoubleClick
      ? await this.around.pick(event.clientX, event.clientY)
      : null;
    // The view has been moved in the meantime: that is what counts.
    if (!point || drag !== this.drag || lastWheel !== this.wheel.lastNotch)
      return;
    const position = this.camera.position
      .clone()
      .sub(point)
      .multiplyScalar(FOCUS_CLOSER)
      .add(point);
    this.goTo(point, position, true);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      isTyping(event.target)
    )
      return;
    const key = event.key.toLowerCase();
    if (ORBIT_KEYS.has(key) ? !usesArrows(event.target) : FLY_KEYS.has(key))
      event.preventDefault();
    else if (key !== "shift") return;
    if (key !== "shift") this.move = null;
    this.keys.add(key);
    this.around.wake();
  };

  private orbitWithKeys(seconds: number): boolean {
    const held = (key: string) => (this.keys.has(key) ? 1 : 0);
    const angle = RADIANS_PER_SECOND * seconds;
    const yaw = (held("arrowleft") - held("arrowright")) * angle;
    const pitch = (held("arrowup") - held("arrowdown")) * angle;
    if (yaw === 0 && pitch === 0) return false;
    this.pivot.copy(this.controls.target);
    this.orbit(yaw, pitch);
    return true;
  }

  private fly(seconds: number): boolean {
    const { direction, forward, right } = this.flight;
    direction.set(0, 0, 0);
    this.camera.getWorldDirection(forward);
    right.crossVectors(forward, this.camera.up).normalize();
    if (this.keys.has("w")) direction.add(forward);
    if (this.keys.has("s")) direction.sub(forward);
    if (this.keys.has("d")) direction.add(right);
    if (this.keys.has("a")) direction.sub(right);
    if (this.keys.has("e")) direction.add(this.camera.up);
    if (this.keys.has("q")) direction.sub(this.camera.up);
    if (direction.lengthSq() === 0) return false;

    const clearance = this.around.clearance();
    const ahead = this.camera.position.distanceTo(this.controls.target);
    const radius = Number.isFinite(clearance)
      ? THREE.MathUtils.clamp(ahead, clearance, clearance * FAR_AHEAD)
      : ahead;
    const speed =
      (radius / SECONDS_TO_FLY_ONE_RADIUS) *
      (this.keys.has("shift") ? FAST : 1);
    const step = direction.normalize().multiplyScalar(speed * seconds);
    this.camera.position.add(step);
    this.controls.target.add(step);
    return true;
  }

  private advanceMove(now: number): boolean {
    const { move } = this;
    if (!move) return false;
    const t = THREE.MathUtils.clamp(
      (now - move.start) / move.milliseconds,
      0,
      1,
    );
    const { target, position } = move.at(t);
    this.controls.target.copy(target);
    this.camera.position.copy(position);
    if (t === 1) this.move = null;
    return true;
  }
}

/**
 * The answer of `pick` if it comes within `patience` milliseconds, or else what `late` finds: `late` runs only then, never when
 * the pick is in time. A pick that fails, or a `late` that fails, is nothing there.
 */
export function pickWithin<T>(
  pick: Promise<T | null>,
  patience: number,
  late: (() => T | null) | null,
): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        resolve(late ? late() : null);
      } catch {
        resolve(null);
      }
    }, patience);
    const answer = (value: T | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    pick.then(answer, () => answer(null));
  });
}

/** A press that may still be a click: the view does not turn until the pointer has gone further than CLICK_PX from where it was pressed. */
export class ClickHold {
  private from: Place | null = null;

  /** `holds`: whether this press is held at all. */
  press(place: Place, holds: boolean): void {
    this.from = holds ? place : null;
  }

  /** Whether the view may turn with the pointer here. Once it may, it may for the rest of the press. */
  lets({ x, y }: Place): boolean {
    if (this.from && Math.hypot(x - this.from.x, y - this.from.y) > CLICK_PX)
      this.from = null;
    return this.from === null;
  }
}

/** The notches of the wheel, and how long the movement of each lasts: as long as the wheel's own rhythm, so that a turn is one movement. */
export class WheelTurn {
  private lastNotchAt = -Infinity;
  private motionMs = 0;

  /** Returns whether this one begins another turn. */
  notch(now: number): boolean {
    const gap = now - this.lastNotchAt;
    const isNewTurn = gap > SAME_TURN_MS;
    this.motionMs = isNewTurn
      ? FIRST_NOTCH_MS
      : Math.min(WHEEL_MOTION_MS, 1.5 * gap);
    this.lastNotchAt = now;
    return isNewTurn;
  }

  /** When the last notch came. */
  get lastNotch(): number {
    return this.lastNotchAt;
  }

  moves(now: number): boolean {
    return now - this.lastNotchAt < this.motionMs;
  }
}

/**
 * Ends the controls' damping when what is left of it cannot be seen any more. Each step is (1 − d) times the
 * one before, so after a step s there is s·(1 − d)/d to come: below `least` (for the pan) and `leastAngle` (for
 * the turn), the controls would go on for half a second of frames that change nothing, and wake a picture at
 * rest whenever those steps add up to one that is seen. Without damping the controls apply all they hold, pan
 * and turn alike, so both must be unseen: a pan's tail during an orbit waits for the orbit's own tail.
 * `targetBefore`, `rotationBefore`: the target and the camera's rotation before this frame's update.
 * Returns whether it ended it.
 */
export function endUnseenTail(
  controls: OrbitControls,
  targetBefore: THREE.Vector3,
  rotationBefore: THREE.Quaternion,
  least: number,
  leastAngle: number,
): boolean {
  const { dampingFactor: d, enableDamping } = controls;
  const step = controls.target.distanceTo(targetBefore);
  const turn = controls.object.quaternion.angleTo(rotationBefore);
  if (!enableDamping || (step === 0 && turn === 0)) return false;
  if (step * (1 - d) >= least * d || turn * (1 - d) >= leastAngle * d)
    return false;
  // Without damping the controls apply what is left at once, and keep nothing.
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = true;
  return true;
}

function shortMove(from: Stand, to: Stand): Omit<Move, "start"> {
  return {
    milliseconds: FOCUS_MS,
    flownTo: null,
    at: (part) => {
      const eased = 1 - (1 - part) ** 3;
      return {
        target: from.target.clone().lerp(to.target, eased),
        position: from.position.clone().lerp(to.position, eased),
      };
    },
  };
}

/** Letters choose an option in a list, and move nothing in the view. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(
      "select, textarea, input:not([type=range], [type=checkbox])",
    ) !== null
  );
}

/** In the side panel the arrows choose, change values and scroll. */
function usesArrows(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("aside") !== null;
}
