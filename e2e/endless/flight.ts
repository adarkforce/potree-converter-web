import type { Page } from "@playwright/test";
import type { Window } from "./resources.js";
import { heightAt, SIDE } from "./terrain.mjs";

/** A place to look at, in the octree's coordinates, and from how far. */
export type Stop = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly distance: number;
};

/** Places all over the land, from the whole of it down to a few steps from the ground. The same ones each time. */
export function stopsOf(count: number): Stop[] {
  const part = (i: number, step: number) => ((i + 1) * step) % 1;
  return Array.from({ length: count }, (_, i) => {
    const [x, y] = [
      (0.02 + 0.96 * part(i, 0.754877666)) * SIDE,
      (0.02 + 0.96 * part(i, 0.569840291)) * SIDE,
    ];
    return {
      x,
      y,
      z: heightAt(x, y),
      distance: 5 * (SIDE / 5) ** part(i, 0.618033989),
    };
  });
}

/** Goes there as a person would: away from the ground, across, and down again. Resolves with the milliseconds of each frame. */
export async function flyTo(
  page: Page,
  from: Stop,
  to: Stop,
  seconds: number,
): Promise<number[]> {
  return page.evaluate(
    async ([start, end, duration]) => {
      const { viewer } = window as unknown as Window;
      const { position } = viewer.shown!.open.cloud;
      const vector = (x: number, y: number, z: number) =>
        Object.assign(viewer.camera.position.clone(), { x, y, z });
      const apart = Math.hypot(end.x - start.x, end.y - start.y);
      const frames: number[] = [];
      await new Promise<void>((resolve) => {
        let [began, last] = [0, 0];
        const step = (now: number) => {
          if (began === 0) began = now;
          else frames.push(now - last);
          last = now;
          const part = Math.min(1, (now - began) / 1000 / duration);
          const eased = part * part * (3 - 2 * part);
          const mix = (a: number, b: number) => a + (b - a) * eased;
          const near = Math.exp(
            mix(Math.log(start.distance), Math.log(end.distance)),
          );
          const distance = near + 4 * eased * (1 - eased) * apart;
          const [x, y, z] = [
            mix(start.x, end.x) + position.x,
            mix(start.y, end.y) + position.y,
            mix(start.z, end.z) + position.z,
          ];
          const turn = eased * 2;
          viewer.navigation.goTo(
            vector(x, y, z),
            vector(
              x + distance * 0.6 * Math.sin(turn),
              y - distance * 0.6 * Math.cos(turn),
              z + distance * 0.8,
            ),
            false,
          );
          if (part < 1) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      });
      return frames;
    },
    [from, to, seconds] as const,
  );
}
