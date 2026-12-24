// How much the interface may move. Moving with the music is what this player is for, so it is on
// until the user picks something else; "system" follows the system's "reduce motion" switch.
// (Many Windows PCs have animation effects off for speed, and the bars stood still there.)
export type MotionMode = "full" | "calm" | "off";

const reduced = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;

export function systemReducesMotion(): boolean {
  return reduced?.matches ?? false;
}

export function onSystemMotionChange(done: () => void): () => void {
  reduced?.addEventListener("change", done);
  return () => reduced?.removeEventListener("change", done);
}

/** "calm": everything but the moving background. */
export function motionMode(setting: string | undefined, systemReduced = systemReducesMotion()): MotionMode {
  if (setting === "calm" || setting === "off") return setting;
  return setting === "system" && systemReduced ? "off" : "full";
}

export const BANDS = 12;
const ATTACK_MS = 60;
const RELEASE_MS = 260;

/** Follows each band's own range, so quiet and loud songs move alike and silence stays still. */
export class Leveler {
  private hi = new Float32Array(BANDS);
  private lo = new Float32Array(BANDS).fill(1);
  next(raw: number[], dtMs: number, out: Float32Array) {
    const dt = Math.min(1, dtMs / 1000);
    for (let i = 0; i < BANDS; i++) {
      const v = Math.max(0, Math.min(1, (raw[i] ?? 0) / 255));
      this.hi[i] = Math.max(v, this.hi[i] - dt * 0.04);
      this.lo[i] = Math.min(v, this.lo[i] + dt * 0.06);
      const range = Math.max(0.14, this.hi[i] - this.lo[i]);
      const audible = Math.max(0, Math.min(1, (v - 0.04) / 0.16));
      out[i] = audible * (0.12 + 0.88 * Math.min(1, (v - this.lo[i]) / range));
    }
  }
}

/** Frame-rate independent smoothing: quick to rise, slow to fall. */
export function ease(from: number, to: number, dtMs: number): number {
  return from + (to - from) * (1 - Math.exp(-dtMs / (to > from ? ATTACK_MS : RELEASE_MS)));
}
