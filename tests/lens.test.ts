import { describe, expect, it } from "vitest";
import { bend, lensMap } from "../src/lib/lens";

describe("glass edge", () => {
  it("bends most at the rim and not at all past the edge", () => {
    let last = bend(0);
    expect(last).toBeGreaterThan(0.9);
    expect(last).toBeLessThanOrEqual(1);
    for (let d = 0.1; d < 1; d += 0.1) {
      expect(bend(d)).toBeLessThan(last);
      last = bend(d);
    }
    expect(bend(1)).toBe(0);
    expect(bend(5)).toBe(0);
  });

  const w = 120;
  const h = 40;
  const map = lensMap(w, h, 20, 12);
  const at = (x: number, y: number) => [...map.slice((y * w + x) * 4, (y * w + x) * 4 + 4)];

  it("leaves the middle of a pane alone", () => {
    expect(at(60, 20)).toEqual([128, 128, 128, 255]);
  });

  it("pulls the rim inwards from every side", () => {
    expect(at(60, 0)[1]).toBeGreaterThan(200); // top: reads from further down
    expect(at(60, h - 1)[1]).toBeLessThan(56);
    expect(at(0, 20)[0]).toBeGreaterThan(200); // left: reads from further right
    expect(at(w - 1, 20)[0]).toBeLessThan(56);
  });

  it("is the same on both sides", () => {
    for (const [x, y] of [[3, 12], [10, 5], [50, 2]]) {
      expect(at(x, y)[0] - 128).toBeCloseTo(128 - at(w - 1 - x, y)[0], -1);
      expect(at(x, y)[1] - 128).toBeCloseTo(128 - at(x, h - 1 - y)[1], -1);
    }
  });
});
