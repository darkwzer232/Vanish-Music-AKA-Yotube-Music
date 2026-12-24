// The pieces that move with the music. All of them draw from lib/pulse, outside React.
import React, { useEffect, useRef } from "react";
import { BANDS } from "../lib/motion";
import { HISTORY, HISTORY_STEP, onPulse, pokePulse, type Pulse } from "../lib/pulse";

/** Sizes a canvas to its box (sharpness capped: it is redrawn many times a second). */
function useCanvas(draw: (ctx: CanvasRenderingContext2D, w: number, h: number, p: Pulse, el: HTMLCanvasElement) => void) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  useEffect(() => {
    const el = ref.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    let w = 0;
    let h = 0;
    const size = new ResizeObserver(([entry]) => {
      const dpr = Math.min(1.5, window.devicePixelRatio || 1);
      w = entry.contentRect.width;
      h = entry.contentRect.height;
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      pokePulse();
    });
    size.observe(el);
    const off = onPulse((p) => {
      if (w < 2 || h < 2) return;
      ctx.clearRect(0, 0, w, h);
      drawRef.current(ctx, w, h, p, el);
    });
    return () => {
      off();
      size.disconnect();
    };
  }, []);
  return ref;
}

/** Colours come from CSS (color, --line-rest), so every theme and the cover accent apply. */
function palette(el: HTMLElement) {
  const css = getComputedStyle(el);
  return {
    live: css.color,
    rest: css.getPropertyValue("--line-rest").trim() || "rgba(255,255,255,.2)",
    led: css.getPropertyValue("--led").trim() === "1",
    peak: css.getPropertyValue("--text-primary").trim() || "#fff",
  };
}

const SPEED = 0.085; // px per ms: how fast the trace leaves the playhead

/**
 * The living line: the seek line itself. Sound enters at the playhead and runs away from it,
 * fading: the played side in the accent colour, the unplayed side quieter.
 */
export const LiveLine: React.FC<{ fraction: () => number; rise?: number }> = ({ fraction, rise = 30 }) => {
  const ref = useCanvas((ctx, w, h, p, el) => {
    const { live, rest } = palette(el);
    const base = h / 2;
    const x0 = Math.max(0, Math.min(1, fraction())) * w;
    const top = Math.min(rise, base - 2);
    const height = (dist: number, reach: number) => {
      const at = dist / SPEED / HISTORY_STEP;
      const i = Math.floor(at);
      if (i >= HISTORY - 1) return 0;
      const f = at - i;
      const v = p.history[i] + (p.history[i + 1] - p.history[i]) * f * f * (3 - 2 * f);
      // The oldest second sinks into the line: cut off there, a loud song left a step.
      const old = Math.min(1, (HISTORY - 1 - at) / 25);
      return Math.pow(v, 1.6) * 1.25 * top * Math.exp(-dist / reach) * old * old * (3 - 2 * old);
    };
    const side = (dir: -1 | 1, end: number, reach: number) => {
      const room = Math.abs(end - x0);
      const span = Math.min(room, reach * 4);
      // Near the end of the line the trace lies down instead of being cut off.
      const y = (d: number) => base - height(d, reach) * Math.min(1, (room - d) / 28);
      ctx.beginPath();
      ctx.moveTo(x0, y(0));
      for (let d = 3; d < span; d += 3) ctx.lineTo(x0 + dir * d, y(d));
      ctx.lineTo(x0 + dir * span, base);
      ctx.lineTo(end, base);
    };
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    // Unplayed: thin and quiet.
    ctx.strokeStyle = rest;
    ctx.lineWidth = 2;
    side(1, w, 46);
    ctx.stroke();
    // Played: the trace, with a soft body under it.
    ctx.strokeStyle = live;
    ctx.fillStyle = live;
    ctx.lineWidth = 2.5;
    side(-1, 0, 170);
    ctx.stroke();
    ctx.lineTo(x0, base);
    ctx.globalAlpha = 0.22;
    ctx.fill();
    ctx.globalAlpha = 1;
  });
  return <canvas ref={ref} className="live-line" aria-hidden="true" />;
};

/** Level at a position 0..1 across the bands, smoothly between neighbours. */
function bandAt(p: Pulse, u: number) {
  const at = u * (BANDS - 1);
  const i = Math.min(BANDS - 2, Math.floor(at));
  const f = at - i;
  const s = f * f * (3 - 2 * f);
  return p.bands[i] + (p.bands[i + 1] - p.bands[i]) * s;
}

const LED = { w: 11, h: 4, gapX: 3, gapY: 2 };
const PEAK_HOLD = 0.5; // seconds a peak stands before it falls
const PEAK_FALL = 14; // rows a second
type Peak = { row: number; at: number };

/** The same row as columns of diodes, with the peaks that hang and fall (Hi-Fi theme). */
function drawDiodes(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  p: Pulse,
  hang: boolean,
  peak: string,
  peaks: Peak[] & { rows?: number }
) {
  const cols = Math.max(3, Math.floor((w + LED.gapX) / (LED.w + LED.gapX)));
  const rows = Math.max(3, Math.floor((h + LED.gapY) / (LED.h + LED.gapY)));
  if (peaks.length !== cols || peaks.rows !== rows) {
    peaks.length = 0; // another size: the old peaks stand in the wrong place
    peaks.rows = rows;
  }
  const left = (w - cols * (LED.w + LED.gapX) + LED.gapX) / 2;
  const lit = new Path2D();
  const dark = new Path2D();
  const top = new Path2D();
  for (let i = 0; i < cols; i++) {
    const own = 0.84 + 0.16 * Math.sin(i * 2.4 + p.time * 1.7);
    const level = Math.round(bandAt(p, i / (cols - 1)) * own * rows);
    const cap = (peaks[i] ??= { row: 0, at: 0 });
    if (level >= cap.row || p.time < cap.at) {
      cap.row = level;
      cap.at = p.time;
    } else if (p.time - cap.at > PEAK_HOLD) {
      cap.row = Math.max(level, cap.row - 1);
      cap.at = p.time - PEAK_HOLD + 1 / PEAK_FALL;
    }
    const x = left + i * (LED.w + LED.gapX);
    for (let r = 0; r < rows; r++) {
      const y = hang ? r * (LED.h + LED.gapY) : h - LED.h - r * (LED.h + LED.gapY);
      (r + 1 === cap.row && cap.row > level ? top : r < level ? lit : dark).rect(x, y, LED.w, LED.h);
    }
  }
  ctx.globalAlpha = 0.12;
  ctx.fill(dark);
  ctx.globalAlpha = 1;
  ctx.fill(lit);
  ctx.fillStyle = peak;
  ctx.fill(top);
}

/** A row of bars: low sounds in the middle, high ones at the edges. `hang` draws downwards. */
export const LiveMeter: React.FC<{ className?: string; hang?: boolean; gap?: number; bar?: number }> = ({
  className = "",
  hang = false,
  gap = 4,
  bar = 4,
}) => {
  const peaks = useRef<Peak[]>([]);
  const ref = useCanvas((ctx, w, h, p, el) => {
    const { live, led, peak } = palette(el);
    ctx.fillStyle = live;
    if (led) return drawDiodes(ctx, w, h, p, hang, peak, peaks.current);
    const n = Math.max(3, Math.floor((w + gap) / (bar + gap)));
    const left = (w - n * (bar + gap) + gap) / 2;
    const mid = (n - 1) / 2;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const u = Math.abs(i - mid) / mid;
      // Neighbouring bars differ a little, so a wide row does not read as one smooth hill.
      const own = 0.78 + 0.22 * Math.sin(i * 2.4 + p.time * 1.7);
      const len = Math.max(bar, bandAt(p, u) * own * h);
      ctx.roundRect(left + i * (bar + gap), hang ? 0 : h - len, bar, len, bar / 2);
    }
    ctx.fill();
  });
  return <canvas ref={ref} className={`live-meter ${className}`} aria-hidden="true" />;
};

const ROW_BANDS = [1, 4, 7, 10];

/** The small sign on the song that plays: four bars that follow the sound. */
export const LiveBars: React.FC<{ className?: string }> = ({ className = "" }) => {
  const ref = useRef<HTMLSpanElement | null>(null);
  useEffect(
    () =>
      onPulse((p) => {
        const bars = ref.current?.children;
        if (!bars) return;
        for (let i = 0; i < bars.length; i++) {
          (bars[i] as HTMLElement).style.transform = `scaleY(${(0.2 + 0.8 * p.bands[ROW_BANDS[i]]).toFixed(3)})`;
        }
      }),
    []
  );
  return (
    <span ref={ref} className={`live-bars ${className}`} aria-hidden="true">
      {ROW_BANDS.map((b) => (
        <i key={b} />
      ))}
    </span>
  );
};

/** Low, middle and high light standing on the player's line. Each is painted once; only its
 *  transform and opacity change, so the graphics card does the work. */
export const MusicField: React.FC = () => {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(
    () =>
      onPulse((p) => {
        const lights = ref.current?.children;
        if (!lights) return;
        const level = [p.bass, (p.bands[4] + p.bands[5] + p.bands[6]) / 3, (p.bands[8] + p.bands[9] + p.bands[10]) / 3];
        for (let i = 0; i < 3; i++) {
          const el = lights[i] as HTMLElement;
          const drift = Math.sin(p.time * (0.21 + i * 0.07) + i * 2.1) * 7;
          el.style.transform = `translate3d(${drift.toFixed(2)}%, 0, 0) scale(${(1 + level[i] * 0.16).toFixed(3)}, ${(0.62 + level[i] * 0.62).toFixed(3)})`;
          el.style.opacity = (0.5 + level[i] * 0.5).toFixed(3);
        }
      }, "ambient"),
    []
  );
  return (
    <div ref={ref} className="music-field" aria-hidden="true">
      <i />
      <i />
      <i />
    </div>
  );
};

/** The sung line grows a little with the voice (the bands between 380 Hz and 3.8 kHz). */
export function useVoice(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    let was: HTMLElement | null = null;
    const stop = onPulse((p) => {
      const el = ref.current;
      if (was && was !== el) was.style.scale = "";
      was = el;
      const voice = (p.bands[4] + p.bands[5] + p.bands[6] + p.bands[7] + p.bands[8]) / 5;
      if (el) el.style.scale = voice > 0.01 ? (1 + voice * 0.03).toFixed(4) : "";
    }, "ambient");
    return () => {
      stop();
      if (was) was.style.scale = "";
    };
  }, [ref]);
}
