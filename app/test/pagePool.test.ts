import { describe, expect, it } from "vitest";
import { PAGE_POINTS, PagePool } from "../src/viewer/gpu/pagePool.js";
import { randoms } from "./packedPointsFixture.js";

describe("PagePool", () => {
  it("never gives a page twice, and uses again what comes back", () => {
    const random = randoms(1);
    const banks: number[] = [];
    const pool = new PagePool(100, 3, (bank) => banks.push(bank));
    const held: Uint32Array[] = [];
    const taken = new Set<number>();
    let refused = 0;
    for (let i = 0; i < 5000; i++) {
      if (random() < 0.45 && held.length > 0) {
        const [pages] = held.splice(Math.floor(random() * held.length), 1);
        for (const page of pages!) taken.delete(page);
        pool.give(pages!);
        continue;
      }
      const points = Math.floor(random() * 20 * PAGE_POINTS);
      const pages = pool.take(points);
      if (!pages) {
        refused++;
        expect(taken.size + Math.ceil(points / PAGE_POINTS)).toBeGreaterThan(
          300,
        );
        continue;
      }
      expect(pages.length).toBe(Math.ceil(points / PAGE_POINTS));
      for (const page of pages) {
        expect(taken.has(page)).toBe(false);
        expect(page).toBeLessThan(300);
        taken.add(page);
      }
      held.push(pages);
      expect(pool.pages).toBe(taken.size);
    }
    expect(banks).toEqual([0, 1, 2]);
    expect(refused).toBeGreaterThan(10);
  });
});
