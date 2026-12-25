// The app's one clock for motion that follows the music.
//
// The player page measures twelve frequency levels; this module asks for them about ten times a
// second, smooths them, and calls every subscriber from a single timer. Subscribers write to a
// canvas or to transform / opacity, never to React state. Nothing runs while the music is
// paused, the window is hidden, nobody listens, or motion is off.
import { api } from "./bridge";
import { isMobile } from "./platform";
import { BANDS, ease, Leveler, motionMode, onSystemMotionChange, type MotionMode } from "./motion";
import { useProgressStore } from "../store/useProgressStore";
import { useAppStore } from "../store/useAppStore";


export interface Pulse {
  /** Smoothed level of each band, 0..1, low to high. */
  bands: Float32Array;
  /** Overall movement and its low end, 0..1. */
  energy: number;
  bass: number;
  /** Overall movement of the last seconds, newest first, one value per HISTORY_STEP ms. */
  history: Float32Array;
  /** Seconds of motion so far: a phase for slow drifts. It stands still when the music does. */
  time: number;
}

type Listener = (p: Pulse) => void;
type Weight = "accent" | "ambient";

export const HISTORY = 96;
export const HISTORY_STEP = 40;

const pulse: Pulse = {
  bands: new Float32Array(BANDS),
  energy: 0,
  bass: 0,
  history: new Float32Array(HISTORY),
  time: 0,
};
const target = new Float32Array(BANDS);
const listeners = new Map<Listener, Weight>();

let leveler = new Leveler();
let timer = 0;
let last = 0;
let askedAt = 0;
let answeredAt = 0;
let asking = false;
let historyDebt = 0;
let once = false;

function mode(): MotionMode {
  const s = useAppStore.getState();
  return s.gaming ? "off" : motionMode(s.settings.motion);
}

function sounding(): boolean {
  // The cross-origin embed cannot supply samples. Don't wake the render loop for silence.
  if ("__TAURI_INTERNALS__" in window) return false;
  const s = useProgressStore.getState();
  // Karaoke covers the whole window: nothing here can be seen under it.
  return s.isPlaying && !s.isBuffering && !useAppStore.getState().karaokeOpen && mode() !== "off";
}

/** Another window in front (a game, for example): half the rate is plenty. */
function frameMs(): number {
  if (!document.hasFocus()) return 66;
  return isMobile || mode() === "calm" ? 50 : 33;
}

function ask(now: number) {
  if (asking || now - askedAt < (document.hasFocus() ? 90 : 160)) return;
  asking = true;
  askedAt = now;
  api
    .getLevels()
    .then((raw) => {
      const at = performance.now();
      if (raw) leveler.next(raw, at - (answeredAt || at), target);
      else target.fill(0);
      answeredAt = at;
    })
    .catch(() => target.fill(0))
    .finally(() => {
      asking = false;
    });
}

function step() {
  timer = 0;
  if (document.hidden || listeners.size === 0) return;
  const now = performance.now();
  const dt = Math.min(200, now - last);
  last = now;
  const live = sounding();
  if (live) ask(now);
  else target.fill(0);

  let sum = 0;
  for (let i = 0; i < BANDS; i++) {
    pulse.bands[i] = ease(pulse.bands[i], target[i], dt);
    sum += pulse.bands[i];
  }
  pulse.energy = sum / BANDS;
  pulse.bass = (pulse.bands[0] + pulse.bands[1] + pulse.bands[2]) / 3;
  if (live) pulse.time += dt / 1000;
  // The trace: what sounded a moment ago, moving away.
  historyDebt += dt;
  const shift = Math.min(HISTORY, Math.floor(historyDebt / HISTORY_STEP));
  if (shift > 0) {
    historyDebt -= shift * HISTORY_STEP;
    pulse.history.copyWithin(shift, 0);
    // A slow frame adds several values at once: a slope between them, not a step.
    const to = pulse.bass * 0.6 + pulse.energy * 0.4;
    const from = pulse.history[shift] ?? to;
    for (let i = 0; i < shift; i++) pulse.history[i] = to + ((from - to) * i) / shift;
  }

  if (mode() === "off") {
    pulse.bands.fill(0);
    pulse.history.fill(0);
    pulse.energy = pulse.bass = 0;
  } else if (!live) for (let i = 0; i < HISTORY; i++) pulse.history[i] *= Math.exp(-dt / 220);

  // After the music stops the picture settles, then the timer ends.
  const moving = live || pulse.energy > 0.004 || pulse.history.some((v) => v > 0.01);
  if (!moving) {
    pulse.bands.fill(0);
    pulse.history.fill(0);
    pulse.energy = pulse.bass = 0;
  }
  const calm = mode() !== "full";
  listeners.forEach((weight, draw) => {
    if (!calm || weight === "accent" || once) draw(pulse);
  });
  once = false;
  if (moving) timer = window.setTimeout(step, frameMs());
}

/** Draw now: the music started, a seek moved the line, or a size changed. */
export function pokePulse() {
  if (timer || document.hidden || listeners.size === 0) return;
  once = true;
  last = performance.now() - 16;
  timer = window.setTimeout(step, 0);
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  useProgressStore.subscribe((s, was) => {
    // A paused player keeps reporting the same moment: nothing to draw.
    if (s.currentTime !== was.currentTime || s.duration !== was.duration || s.isPlaying !== was.isPlaying || s.isBuffering !== was.isBuffering)
      pokePulse();
  });
  let track = useAppStore.getState().playback.track?.id;
  useAppStore.subscribe((s) => {
    if (s.playback.track?.id !== track) {
      track = s.playback.track?.id;
      leveler = new Leveler();
    }
  });
  document.addEventListener("visibilitychange", pokePulse);
  // Theme, accent and the motion choice all end up on <html>; canvases read their colours there.
  new MutationObserver(pokePulse).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["style", "data-theme", "data-custom", "data-still"],
  });
  onSystemMotionChange(pokePulse);
}

/** "ambient" listeners (the background) rest in the calm mode; "accent" ones keep moving. */
export function onPulse(draw: Listener, weight: Weight = "accent"): () => void {
  wire();
  listeners.set(draw, weight);
  once = true;
  pokePulse();
  return () => {
    listeners.delete(draw);
  };
}
