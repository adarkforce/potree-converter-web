import * as THREE from "three";
import type { Stand } from "./framing.js";

/** How far to back off while crossing a distance: the value that people found most pleasant in Van Wijk and Nuij's study. */
const RHO = 1.4;
const SECONDS_PER_LENGTH = 1.5;

export type Flight = {
  /** In the path's own measure, the same for a zoom by a factor and for a move across some parts of the picture. */
  readonly length: number;
  readonly milliseconds: number;
  /** From 0 to 1. */
  at(part: number): Stand;
};

/**
 * The way from one view to another that looks evenly fast: up, across and down
 * again (Van Wijk and Nuij, "Smooth and efficient zooming and panning", 2003).
 * In a straight line, the last thousandth of the way would hold all there is to
 * see of a flight from a country to a street.
 */
export function flightBetween(from: Stand, to: Stand): Flight {
  const start = sphericalOf(from);
  const end = sphericalOf(to);
  const [near, far] = [start.radius, end.radius];
  const across = from.target.distanceTo(to.target);
  const turn = Math.atan2(
    Math.sin(end.theta - start.theta),
    Math.cos(end.theta - start.theta),
  );
  const straight = across < near * 1e-3 && across < far * 1e-3;
  /** Where on the curve an end is that is `size` away from its target. */
  const placeOf = (size: number, sign: number) =>
    -Math.asinh(
      (far ** 2 - near ** 2 + sign * RHO ** 4 * across ** 2) /
        (2 * size * RHO ** 2 * across),
    );
  const [r0, r1] = straight ? [0, 0] : [placeOf(near, 1), placeOf(far, -1)];
  const length = straight
    ? Math.abs(Math.log(far / near)) / RHO
    : (r1 - r0) / RHO;

  const at = (part: number): Stand => {
    if (part >= 1)
      return { target: to.target.clone(), position: to.position.clone() };
    const eased = part * part * (3 - 2 * part);
    const s = eased * length;
    const radius = straight
      ? near * (far / near) ** eased
      : (near * Math.cosh(r0)) / Math.cosh(RHO * s + r0);
    const gone = straight
      ? eased
      : (near * (Math.cosh(r0) * Math.tanh(RHO * s + r0) - Math.sinh(r0))) /
        (RHO ** 2 * across);
    const target = from.target.clone().lerp(to.target, gone);
    const offset = new THREE.Vector3().setFromSpherical(
      new THREE.Spherical(
        radius,
        start.phi + (end.phi - start.phi) * eased,
        start.theta + turn * eased,
      ),
    );
    return { target, position: target.clone().add(lying(offset)) };
  };
  return { length, milliseconds: length * SECONDS_PER_LENGTH * 1000, at };
}

/** The camera's place around its target. three.js measures angles from y, and here z is up. */
const sphericalOf = ({ target, position }: Stand) =>
  new THREE.Spherical().setFromVector3(upright(position.clone().sub(target)));
const upright = ({ x, y, z }: THREE.Vector3) => new THREE.Vector3(x, z, -y);
const lying = ({ x, y, z }: THREE.Vector3) => new THREE.Vector3(x, -z, y);
