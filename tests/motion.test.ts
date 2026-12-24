import { describe, expect, it } from "vitest";
import { BANDS, ease, Leveler, motionMode } from "../src/lib/motion";

const flat = (v: number) => new Array(BANDS).fill(v);

describe("motionMode", () => {
  it("moves by default, also where the system's animation effects are off", () => {
    expect(motionMode(undefined, true)).toBe("full");
    expect(motionMode("auto", true)).toBe("full");
    expect(motionMode("full", true)).toBe("full");
  });
  it("follows the system only when asked to", () => {
    expect(motionMode("system", true)).toBe("off");
    expect(motionMode("system", false)).toBe("full");
    expect(motionMode("calm", false)).toBe("calm");
    expect(motionMode("off", false)).toBe("off");
  });
});

describe("Leveler", () => {
  const swing = (lo: number, hi: number) => {
    const l = new Leveler();
    const out = new Float32Array(BANDS);
    let min = 1;
    let max = 0;
    for (let i = 0; i < 60; i++) {
      l.next(flat(i % 5 === 0 ? hi : lo), 100, out);
      if (i > 20) {
        min = Math.min(min, out[0]);
        max = Math.max(max, out[0]);
      }
    }
    return max - min;
  };
  it("moves for a quiet song nearly as much as for a loud one", () => {
    expect(swing(50, 100)).toBeGreaterThan(0.6);
    expect(swing(150, 230)).toBeGreaterThan(0.6);
  });
  it("keeps silence still and survives missing bands", () => {
    const out = new Float32Array(BANDS).fill(1);
    new Leveler().next([], 100, out);
    expect(Math.max(...out)).toBe(0);
  });
});

describe("ease", () => {
  it("gives the same result whatever the frame rate", () => {
    let slow = 0;
    let fast = 0;
    for (let i = 0; i < 2; i++) slow = ease(slow, 1, 50);
    for (let i = 0; i < 10; i++) fast = ease(fast, 1, 10);
    expect(fast).toBeCloseTo(slow, 5);
  });
  it("rises faster than it falls", () => {
    expect(ease(0, 1, 50)).toBeGreaterThan(1 - ease(1, 0, 50));
  });
});
