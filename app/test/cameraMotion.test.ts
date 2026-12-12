import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { CameraMotion } from "../src/viewer/camera/cameraMotion.js";

/** A camera moved for `seconds` at 60 frames a second by `step`, and the motion that watched it. */
function watch(
  step: (camera: THREE.PerspectiveCamera, seconds: number) => void,
  seconds: number,
) {
  const camera = new THREE.PerspectiveCamera(60, 1.6, 1, 1e5);
  camera.position.set(0, -100, 50);
  camera.lookAt(0, 0, 0);
  const motion = new CameraMotion();
  for (
    let frame = 0, now = 0;
    now <= seconds * 1000;
    frame++, now = (frame * 1000) / 60
  ) {
    step(camera, now / 1000);
    camera.updateMatrixWorld();
    motion.update(camera, now, frame > 0);
  }
  return { camera, motion };
}

describe("CameraMotion", () => {
  it("has nothing to say of a camera that has stopped", () => {
    const { camera, motion } = watch(
      (one, seconds) => one.position.set(30 * seconds, -100, 50),
      0.5,
    );
    expect(motion.after(camera, 1)).not.toBeNull();
    motion.update(camera, 600, false);
    expect(motion.after(camera, 1)).toBeNull();
  });

  it("forgets the motion before a jump", () => {
    const { camera, motion } = watch(
      (one, seconds) => one.position.set(30 * seconds, -100, 50),
      0.5,
    );
    motion.reset();
    camera.position.set(5000, 5000, 50);
    motion.update(camera, 520, true); // the jump itself is not a velocity
    expect(motion.after(camera, 1)).toBeNull();
    camera.position.x += 0.5;
    motion.update(camera, 520 + 1000 / 60, true);
    expect(
      motion.after(camera, 0.05)!.position.x - camera.position.x,
    ).toBeLessThan(1);
  });

  it("sees a turn ahead, as far as a short wait goes", () => {
    const speed = 1.2; // radians a second, about a turn in five seconds
    const turn = (camera: THREE.PerspectiveCamera, seconds: number) => {
      camera.position
        .set(0, -100, 50)
        .applyAxisAngle(new THREE.Vector3(0, 0, 1), speed * seconds);
      camera.up.set(0, 0, 1);
      camera.lookAt(0, 0, 0);
    };
    const { camera, motion } = watch(turn, 1);
    const ahead = motion.after(camera, 0.2)!;
    const real = new THREE.PerspectiveCamera().copy(camera);
    turn(real, 1 + 0.5 * (1 - Math.exp(-0.2 / 0.5)));
    // Where it looks and where it is: the orbit is seen as a turn about an axis, off by little compared with how far it turned.
    const looks = (one: THREE.Camera) =>
      one.getWorldDirection(new THREE.Vector3());
    expect(looks(ahead).angleTo(looks(real))).toBeLessThan(0.02);
    expect(looks(ahead).angleTo(looks(camera))).toBeGreaterThan(0.15);
    expect(ahead.position.distanceTo(real.position)).toBeLessThan(0.2); // a straight line would be 2 off
  });

  it("goes as far as people keep moving, and no further, however slow the line", () => {
    const speed = 30;
    const { camera, motion } = watch(
      (one, seconds) => one.position.set(speed * seconds, -100, 50),
      1,
    );
    const at = (wait: number) =>
      motion.after(camera, wait)!.position.x - camera.position.x;
    // The reach of a wait h is T(1 − e^(−h/T)): a little less than v·h already, and not a straight line.
    const reach = (wait: number) => speed * 0.5 * (1 - Math.exp(-wait / 0.5));
    expect(at(0.05)).toBeCloseTo(reach(0.05), 2);
    expect(at(0.5)).toBeCloseTo(reach(0.5), 1);
    expect(at(0.5)).toBeLessThan(speed * 0.5 * 0.7);
    expect(at(10)).toBeLessThanOrEqual(speed * 0.5 + 0.01);
    expect(at(10)).toBeGreaterThan(speed * 0.49);
  });

  describe("a camera that turns where it stands", () => {
    const AXIS = new THREE.Vector3(1, 2, 2).normalize();
    /** Turns at 1 radian a second about an axis that leans over all three, its quaternion written with the sign that `sign(frame)` gives. */
    const turning = (sign = (_frame: number) => 1) => {
      let frame = 0;
      return (camera: THREE.PerspectiveCamera, seconds: number) => {
        const { x, y, z, w } = new THREE.Quaternion().setFromAxisAngle(
          AXIS,
          seconds,
        );
        const flip = sign(frame++);
        camera.position.set(0, -100, 50);
        camera.quaternion.set(flip * x, flip * y, flip * z, flip * w);
      };
    };
    /** How far, in radians, the camera of `after` is from one that has turned for 1 second and then 0.2 seconds of what people keep up. */
    const miss = (motion: CameraMotion, camera: THREE.PerspectiveCamera) =>
      motion
        .after(camera, 0.2)!
        .quaternion.angleTo(
          new THREE.Quaternion().setFromAxisAngle(
            AXIS,
            1 + 0.5 * (1 - Math.exp(-0.4)),
          ),
        );

    it("sees the turn ahead, as far as people keep it up in 0.2 seconds", () => {
      const { camera, motion } = watch(turning(), 1);
      expect(miss(motion, camera)).toBeLessThan(0.002);
    });

    it("sees the same turn when the sign of its quaternion changes from frame to frame", () => {
      const { camera, motion } = watch(
        turning((frame) => (frame % 2 === 0 ? 1 : -1)),
        1,
      );
      expect(miss(motion, camera)).toBeLessThan(0.002);
    });

    it("has nothing to say of it once it has stopped", () => {
      const { camera, motion } = watch(turning(), 1);
      motion.update(camera, 1100, false);
      expect(motion.after(camera, 0.2)).toBeNull();
    });

    it("has nothing to say of it after a reset", () => {
      const { camera, motion } = watch(turning(), 1);
      motion.reset();
      expect(motion.after(camera, 0.2)).toBeNull();
    });
  });

  it("has nothing to say of a camera that moved in a line after a reset", () => {
    const { camera, motion } = watch(
      (one, seconds) => one.position.set(30 * seconds, -100, 50),
      0.5,
    );
    motion.reset();
    expect(motion.after(camera, 0.2)).toBeNull();
  });

  it("keeps what it knows when asked again in the same instant", () => {
    const line = (one: THREE.PerspectiveCamera, seconds: number) =>
      one.position.set(30 * seconds, -100, 50);
    const { camera, motion } = watch(line, 0.5);
    const before = motion.after(camera, 0.2)!.position.toArray();
    motion.update(camera, 500, true);
    expect(motion.after(camera, 0.2)!.position.toArray()).toEqual(before);
  });

  it("slides along the axis of a turn while it turns, as a screw does", () => {
    const climb = 10;
    const { camera, motion } = watch((one, seconds) => {
      one.position.set(0, -100, 50 + climb * seconds);
      one.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), seconds);
    }, 2);
    const ahead = motion.after(camera, 0.2)!;
    expect(ahead.position.z - camera.position.z).toBeCloseTo(
      climb * 0.5 * (1 - Math.exp(-0.4)),
      1,
    );
  });

  it("has its matrix in the world as the place it says", () => {
    const { camera, motion } = watch(
      (one, seconds) => one.position.set(30 * seconds, -100, 50),
      0.5,
    );
    const ahead = motion.after(camera, 0.2)!;
    expect(ahead.matrixWorld.elements.slice(12, 15)).toEqual(
      ahead.position.toArray(),
    );
  });
});
