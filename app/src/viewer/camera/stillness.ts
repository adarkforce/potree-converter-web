import * as THREE from "three";

/** In radians: a tenth of a pixel on a large screen. */
export const STILL = 5e-5;
/**
 * Frames that a movement outlasts its last change. A drag on a screen faster than the mouse has frames
 * with no pointer event in them: the movement goes on through them.
 */
export const SETTLE_FRAMES = 2;
/**
 * Of a step that is seen: one this small, in each frame, keeps a movement going. The controls' damping creeps in
 * such steps toward a rest that can still be a step that is seen away, and they add up to one every few frames;
 * Navigation ends the creep once what is left of it, pan and turn, cannot be seen (at 0.087 of a step with its
 * damping of 0.08). The controls do not damp a zoom: it has no tail.
 */
const CREEP = 0.05;

/**
 * Whether the camera moves, by something that can be seen: the controls come to rest over many steps far
 * smaller than a pixel. Two answers, for two uses. `changed` is this frame's, for what looks ahead of the
 * camera: it stops as the camera stops. `moving` ends once per movement, after a few frames with no change,
 * for the picture: coarser while moving, finer at rest, and never both in turn while the camera settles.
 */
export class Stillness {
  /** Where the camera was when it last changed. */
  private readonly position = new THREE.Vector3();
  private readonly rotation = new THREE.Quaternion();
  /** Where it was in the last frame. */
  private readonly lastPosition = new THREE.Vector3();
  private readonly lastRotation = new THREE.Quaternion();
  private stillFrames = SETTLE_FRAMES + 1;
  changed = false;
  moving = false;

  /**
   * In each frame, after the controls. `near`: how far the nearest thing seen is. `steered`: a hand or a
   * flight moves the camera now. `holding`: a movement is under way that has not reached the camera yet.
   */
  update(
    camera: THREE.Camera,
    near: number,
    steered: boolean,
    holding: boolean,
  ): boolean {
    const { position, quaternion } = camera;
    const crossed =
      position.distanceTo(this.position) >= near * STILL ||
      quaternion.angleTo(this.rotation) >= STILL;
    const creeps =
      this.moving &&
      (position.distanceTo(this.lastPosition) >= near * STILL * CREEP ||
        quaternion.angleTo(this.lastRotation) >= STILL * CREEP);
    this.lastPosition.copy(position);
    this.lastRotation.copy(quaternion);
    if (crossed) this.standAt(camera);
    this.changed = crossed || steered;
    this.stillFrames =
      this.changed || holding || creeps
        ? 0
        : Math.min(this.stillFrames + 1, SETTLE_FRAMES + 1);
    const moving = this.stillFrames <= SETTLE_FRAMES;
    // From where it came to rest: what is left of a movement there cannot add up to a step that is seen.
    if (this.moving && !moving) this.standAt(camera);
    return (this.moving = moving);
  }

  private standAt({ position, quaternion }: THREE.Camera): void {
    this.position.copy(position);
    this.rotation.copy(quaternion);
  }
}
