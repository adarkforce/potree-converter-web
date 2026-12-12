import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { describe, expect, it } from "vitest";
import { endUnseenTail, WheelTurn } from "../src/viewer/camera/navigation.js";
import {
  SETTLE_FRAMES,
  STILL,
  Stillness,
} from "../src/viewer/camera/stillness.js";

const NEAR = 10;
const SEEN = NEAR * STILL;

/** A pan with OrbitControls' own damping, `frames` long, then let go: whether each frame counts as moving. */
function pan(
  decide: (
    camera: THREE.PerspectiveCamera,
    controls: OrbitControls,
    before: THREE.Vector3,
    turnedFrom: THREE.Quaternion,
  ) => boolean,
  frames = 30,
  speed = 40 * SEEN,
): boolean[] {
  const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 1000);
  camera.position.set(0, 0, NEAR);
  const controls = new OrbitControls(camera);
  controls.enableRotate = false;
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.update();
  const offset = (controls as unknown as { _panOffset: THREE.Vector3 })
    ._panOffset;
  const before = new THREE.Vector3();
  const turnedFrom = new THREE.Quaternion();
  const moving: boolean[] = [];
  for (let frame = 0; frame < 200; frame++) {
    if (frame < frames) offset.x += speed;
    before.copy(controls.target);
    turnedFrom.copy(camera.quaternion);
    controls.update();
    moving.push(decide(camera, controls, before, turnedFrom));
  }
  return moving;
}

const edges = (moving: readonly boolean[]) =>
  moving.reduce(
    (count, now, i) => count + (i > 0 && moving[i - 1] && !now ? 1 : 0),
    0,
  );

describe("Stillness", () => {
  /** A pan of 30 frames whose tail ends once it cannot be seen: where the target is, and whether the frame moves. */
  const endedPan = () => {
    const stillness = new Stillness();
    const targets: number[] = [];
    const moving = pan((camera, controls, start, turnedFrom) => {
      endUnseenTail(controls, start, turnedFrom, SEEN, STILL);
      targets.push(controls.target.x);
      return stillness.update(camera, NEAR, false, false);
    });
    return { targets, moving, rest: moving.indexOf(false, 1) };
  };

  it("ends a pan of 30 frames once, at frame 105, when what is left of the damping cannot be seen", () => {
    const { moving, rest } = endedPan();
    expect([edges(moving), rest]).toEqual([1, 105]);
  });

  it("leaves the camera still once a pan has ended", () => {
    const { targets, moving, rest } = endedPan();
    expect(moving.slice(rest).every((one) => !one)).toBe(true);
    expect(new Set(targets.slice(rest)).size).toBe(1);
  });

  it("does not end a pan's tail while an orbit is under way: the orbit's turn would be applied at once", () => {
    const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 1000);
    camera.position.set(0, 0, NEAR);
    const controls = new OrbitControls(camera);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.update();
    const internal = controls as unknown as {
      _panOffset: THREE.Vector3;
      _sphericalDelta: THREE.Spherical;
    };
    const target = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const turns: number[] = [];
    let ended = -1;
    for (let frame = 0; frame < 400; frame++) {
      if (frame < 5) internal._panOffset.x += 40 * SEEN;
      if (frame >= 20 && frame < 150) internal._sphericalDelta.theta += 0.004;
      target.copy(controls.target);
      rotation.copy(camera.quaternion);
      controls.update();
      if (endUnseenTail(controls, target, rotation, SEEN, STILL) && ended < 0)
        ended = frame;
      turns.push(camera.quaternion.angleTo(rotation));
    }
    // Each frame turns by at most what the damping gives: 0.08 of 0.004 / 0.08, the steady turn.
    expect(Math.max(...turns)).toBeLessThan(0.0041);
    // Both tails end, once neither can be seen, after the orbit.
    expect(ended).toBeGreaterThan(150);
    expect(turns.slice(ended + 1).every((turn) => turn === 0)).toBe(true);
  });

  it("goes on through drag frames that have no pointer event in them", () => {
    const camera = new THREE.PerspectiveCamera();
    const stillness = new Stillness();
    const moving: boolean[] = [];
    for (let frame = 0; frame < 60; frame++) {
      if (frame % 2 === 0) camera.position.x += 5 * SEEN;
      moving.push(stillness.update(camera, NEAR, false, false));
    }
    expect(moving.every(Boolean)).toBe(true);
  });

  /** Five frames after ten that moved by a visible step each. */
  const afterCrispStop = () => {
    const camera = new THREE.PerspectiveCamera();
    const stillness = new Stillness();
    for (let frame = 0; frame < 10; frame++) {
      camera.position.x += 5 * SEEN;
      stillness.update(camera, NEAR, false, false);
    }
    return Array.from({ length: 5 }, () => {
      stillness.update(camera, NEAR, false, false);
      return { moving: stillness.moving, changed: stillness.changed };
    });
  };

  it("comes to rest SETTLE_FRAMES frames after a crisp stop", () => {
    expect(afterCrispStop().map(({ moving }) => moving)).toEqual(
      Array.from({ length: 5 }, (_, i) => i < SETTLE_FRAMES),
    );
  });

  it("stops looking ahead at once after a crisp stop", () => {
    expect(afterCrispStop().map(({ changed }) => changed)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("moves while held, as by a turning wheel, without looking ahead", () => {
    const camera = new THREE.PerspectiveCamera();
    const stillness = new Stillness();
    for (let frame = 0; frame < 10; frame++) {
      expect(stillness.update(camera, NEAR, false, true)).toBe(true);
      expect(stillness.changed).toBe(false);
    }
    expect(
      [1, 2, 3].map(() => stillness.update(camera, NEAR, false, false)),
    ).toEqual([true, true, false]);
  });
});

describe("Stillness, frame by frame", () => {
  const AXIS = new THREE.Vector3(0, 0, 1);
  /** One frame after another, the camera put at `xs` and turned by `turns`: what `changed` and `moving` say after each. */
  const frames = (xs: readonly number[], turns: readonly number[] = []) => {
    const camera = new THREE.PerspectiveCamera();
    const stillness = new Stillness();
    return xs.map((x, i) => {
      camera.position.x = x;
      camera.quaternion.setFromAxisAngle(AXIS, turns[i] ?? 0);
      stillness.update(camera, NEAR, false, false);
      return [stillness.changed, stillness.moving];
    });
  };
  /** The smallest step that is seen, at distance NEAR. */
  const SEEN_STEP = NEAR * STILL;

  it("is at rest, with nothing changed, before the first frame", () => {
    const stillness = new Stillness();
    expect([stillness.changed, stillness.moving]).toEqual([false, false]);
  });

  it("is at rest in the first frame of a camera that has not moved", () => {
    expect(frames([0])).toEqual([[false, false]]);
  });

  it("sees a step of exactly the smallest step that is seen", () => {
    expect(frames([SEEN_STEP])).toEqual([[true, true]]);
  });

  it("does not see a step of half that", () => {
    expect(frames([SEEN_STEP / 2])).toEqual([[false, false]]);
  });

  it("sees a turn of 0.001 radians of a camera that stays where it is", () => {
    expect(frames([0], [0.001])).toEqual([[true, true]]);
  });

  it("adds up steps that cannot be seen each: the third, 1.2 times the smallest from the first, is seen", () => {
    const at = 100;
    expect(
      frames([at, at + SEEN_STEP * 0.6, at + SEEN_STEP * 1.2]).map(([c]) => c),
    ).toEqual([true, false, true]);
  });

  it("goes on through steps of 0.6 of the smallest, which creep and are not seen, and ends 3 frames after the last", () => {
    const creeping = [1, 2, 3].map((i) => 100 + SEEN_STEP * 0.6 * i);
    const last = 100 + SEEN_STEP * 0.6 * 3;
    expect(frames([...creeping, last, last, last]).map(([, m]) => m)).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
    ]);
  });

  it("goes on through turns of 3e-6 radians, which creep and are not seen", () => {
    const turns = [1, 2, 3, 4].map((i) => 0.5 + 3e-6 * i);
    expect(frames([0, 0, 0, 0], turns).map(([, m]) => m)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it("does not go on through a step of 0.04 of the smallest, which is below what creeps", () => {
    const next = 100 + SEEN_STEP * 0.04;
    expect(frames([100, next, next, next]).map(([, m]) => m)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("is at rest 3 frames after a turn, once the camera is held at the angle it turned to", () => {
    expect(
      frames([0, 0, 0, 0, 0], [0.001, 0.001, 0.001, 0.001, 0.001]).map(
        ([, m]) => m,
      ),
    ).toEqual([true, true, true, false, false]);
  });

  it("measures from where the camera came to rest: a step of 0.6 after it is not seen", () => {
    const at = 100;
    const next = at + SEEN_STEP * 0.6;
    const after = frames([at, next, next, next, next, next + SEEN_STEP * 0.6]);
    expect(after.map(([c]) => c)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("endUnseenTail, on its own", () => {
  /** Controls of which only what it reads is there; `damped` says whether their damping is on when `update` runs. */
  const controlsMoved = (step: number, turn: number, enableDamping = true) => {
    const damped: boolean[] = [];
    const controls = {
      dampingFactor: 0.5,
      enableDamping,
      target: new THREE.Vector3(step, 0, 0),
      object: { quaternion: { angleTo: () => turn } },
      update: () => damped.push(controls.enableDamping),
    };
    return { controls: controls as unknown as OrbitControls, damped };
  };
  const end = (step: number, turn: number, enableDamping = true) => {
    const { controls, damped } = controlsMoved(step, turn, enableDamping);
    const ended = endUnseenTail(
      controls,
      new THREE.Vector3(),
      new THREE.Quaternion(),
      1,
      1,
    );
    return { ended, damped, damping: controls.enableDamping };
  };

  it("ends a tail of 0.5 that cannot be seen, with the damping off for the last update and on again after", () => {
    expect(end(0.5, 0.5)).toEqual({
      ended: true,
      damped: [false],
      damping: true,
    });
  });

  it("does not end a tail that moved 0.5 and turned 1, which is as much as can be seen", () => {
    expect(end(0.5, 1).ended).toBe(false);
  });

  it("does not end a tail that moved 1 and turned 0.5, which is as much as can be seen", () => {
    expect(end(1, 0.5).ended).toBe(false);
  });

  it("does not end a tail that moved 0.4 and turned 3, which is seen by its turn", () => {
    expect(end(0.4, 3).ended).toBe(false);
  });

  it("ends a tail that did not move and turned 0.5", () => {
    expect(end(0, 0.5).ended).toBe(true);
  });

  it("ends a tail that moved 0.5 and did not turn", () => {
    expect(end(0.5, 0).ended).toBe(true);
  });

  it("leaves a camera that did not move or turn as it is", () => {
    expect(end(0, 0)).toEqual({ ended: false, damped: [], damping: true });
  });

  it("leaves controls without damping as they are, with nothing left to end", () => {
    expect(end(0.5, 0.5, false)).toEqual({
      ended: false,
      damped: [],
      damping: false,
    });
  });
});

describe("WheelTurn", () => {
  const frames = (wheel: WheelTurn, from: number, to: number) => {
    const still: number[] = [];
    for (let now = from; now < to; now += 8)
      if (!wheel.moves(now)) still.push(now);
    return still;
  };

  it("is one movement for a notched wheel turned quickly", () => {
    const wheel = new WheelTurn();
    for (let notch = 0; notch < 8; notch++) {
      const now = 1000 + notch * 80;
      expect(wheel.notch(now)).toBe(notch === 0);
      expect(frames(wheel, now, now + 80)).toEqual([]);
    }
  });

  it("lets a single notch come to rest between 100 and 130 ms after it", () => {
    const wheel = new WheelTurn();
    wheel.notch(1000);
    expect([wheel.moves(1100), wheel.moves(1130)]).toEqual([true, false]);
  });

  it("is another turn when the wheel was still for more than 250 ms, and the same one at 250 ms", () => {
    const wheel = new WheelTurn();
    wheel.notch(1000);
    expect([wheel.notch(1250), wheel.notch(1501)]).toEqual([false, true]);
  });

  it("is at rest 120 ms after a single notch", () => {
    const wheel = new WheelTurn();
    wheel.notch(1000);
    expect(wheel.moves(1120)).toBe(false);
  });

  it("lets a wheel turned slowly come to rest between notches 200 ms apart", () => {
    const wheel = new WheelTurn();
    wheel.notch(1000);
    wheel.notch(1200);
    expect([wheel.moves(1350), wheel.moves(1370)]).toEqual([true, false]);
  });
});
