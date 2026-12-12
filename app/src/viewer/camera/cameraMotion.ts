import * as THREE from "three";

/** Of the velocity: a few frames, so that one uneven frame does not throw it. */
const SMOOTHING_S = 0.1;
/**
 * How long a person keeps a movement up, as an exponential: what they will have
 * moved after `h` seconds is v·T·(1 − e^(−h/T)). About v·h for a short wait, and
 * never more than v·T for a long one, as people stop.
 */
const KEEPS_UP_S = 0.5;

/**
 * Where the camera will be when what is asked for now arrives. Nodes are loaded for
 * that camera and drawn for the one of now: a node that has left the picture by the
 * time it would come is not asked for, and one that is coming into it is asked for
 * early. The wait is the line's own, measured, so a slow line looks further ahead.
 */
export class CameraMotion {
  /** Of the position, in units a second, and of the rotation, as an axis times radians a second: both in the camera's axes. */
  private readonly velocity = new THREE.Vector3();
  private readonly spin = new THREE.Vector3();
  private readonly position = new THREE.Vector3();
  private readonly rotation = new THREE.Quaternion();
  private readonly step = new THREE.Quaternion();
  private readonly move = new THREE.Vector3();
  private readonly centre = new THREE.Vector3();
  private readonly own = new THREE.Quaternion();
  private readonly worldVelocity = new THREE.Vector3();
  private readonly worldSpin = new THREE.Vector3();
  private time: number | null = null;
  readonly ahead = new THREE.PerspectiveCamera();

  /** In each frame. A camera that stands still has no velocity, whatever it had before. */
  update(camera: THREE.PerspectiveCamera, now: number, moving: boolean): void {
    if (!moving || this.time === null) {
      this.velocity.set(0, 0, 0);
      this.spin.set(0, 0, 0);
    } else {
      const seconds = (now - this.time) / 1000;
      if (seconds <= 0) return;
      const weight = 1 - Math.exp(-seconds / SMOOTHING_S);
      // Kept in the camera's own axes: there a steady orbit or turn has one velocity, and in the world's it turns with it.
      const own = this.own.copy(camera.quaternion).invert();
      this.move
        .subVectors(camera.position, this.position)
        .divideScalar(seconds)
        .applyQuaternion(own);
      this.velocity.lerp(this.move, weight);
      // From the last rotation to this one, in the world's axes.
      this.step.copy(camera.quaternion).multiply(this.rotation.invert());
      if (this.step.w < 0)
        this.step.set(-this.step.x, -this.step.y, -this.step.z, -this.step.w);
      const angle = 2 * Math.acos(Math.min(1, this.step.w));
      const sine = Math.sqrt(Math.max(0, 1 - this.step.w * this.step.w));
      this.move
        .set(this.step.x, this.step.y, this.step.z)
        .multiplyScalar(sine > 1e-9 ? angle / sine / seconds : 0)
        .applyQuaternion(own);
      this.spin.lerp(this.move, weight);
    }
    this.position.copy(camera.position);
    this.rotation.copy(camera.quaternion);
    this.time = now;
  }

  /** The camera has jumped, as to a new cloud: what it did before says nothing about what it does next. */
  reset(): void {
    this.time = null;
    this.velocity.set(0, 0, 0);
    this.spin.set(0, 0, 0);
  }

  /** The camera after `seconds`, or null when it stands still. */
  after(
    camera: THREE.PerspectiveCamera,
    seconds: number,
  ): THREE.PerspectiveCamera | null {
    if (this.velocity.lengthSq() === 0 && this.spin.lengthSq() === 0)
      return null;
    const reach = KEEPS_UP_S * (1 - Math.exp(-seconds / KEEPS_UP_S));
    const { ahead } = this;
    // Back in the world's axes, as the camera is turned now.
    const velocity = this.worldVelocity
      .copy(this.velocity)
      .applyQuaternion(camera.quaternion);
    const spin = this.worldSpin
      .copy(this.spin)
      .applyQuaternion(camera.quaternion);
    ahead.copy(camera);
    const rate = spin.length();
    if (rate * reach < 1e-6) ahead.position.addScaledVector(velocity, reach);
    else {
      // A rigid motion is a turn about an axis and a slide along it: an orbit stays one, a pan a line.
      const axis = this.move.copy(spin).divideScalar(rate);
      const turn = this.step.setFromAxisAngle(axis, rate * reach);
      const along = velocity.dot(axis);
      const centre = this.centre
        .crossVectors(spin, velocity)
        .divideScalar(rate * rate)
        .add(camera.position);
      ahead.position
        .sub(centre)
        .applyQuaternion(turn)
        .add(centre)
        .addScaledVector(axis, along * reach);
      ahead.quaternion.premultiply(turn);
    }
    ahead.updateMatrixWorld();
    return ahead;
  }
}
