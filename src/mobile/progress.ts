import { useEffect, useRef } from "react";
import { useProgressStore } from "../store/useProgressStore";
import { useAppStore } from "../store/useAppStore";

/**
 * Smooth playback position without React re-renders.
 *
 * The player reports time every ~450 ms (useProgressStore). Between reports we extrapolate on
 * a 4 Hz timer (not rAF: a per-frame loop keeps the WebView rendering at 60 fps) and hand the value to `onFrame`, which writes straight to the DOM
 * (transform / textContent). The loop only runs while playing and the page is visible.
 */
export function useSmoothProgress(
  onFrame: (time: number, duration: number) => void,
  enabled = true
) {
  const cbRef = useRef(onFrame);
  cbRef.current = onFrame;

  useEffect(() => {
    if (!enabled) return;
    let raf = 0;
    let base = useProgressStore.getState();
    let baseAt = performance.now();

    const estimate = () => {
      const { currentTime, duration, isPlaying, isBuffering } = base;
      if (!isPlaying || isBuffering) return currentTime;
      const rate = useAppStore.getState().playback.playbackRate || 1;
      const t = currentTime + ((performance.now() - baseAt) / 1000) * rate;
      return duration > 0 ? Math.min(t, duration) : t;
    };

    const frame = () => {
      raf = 0;
      cbRef.current(estimate(), base.duration);
      if (base.isPlaying && !document.hidden) raf = window.setTimeout(frame, 250);
    };
    const kick = () => {
      // Hidden: nothing to draw; becoming visible starts it again.
      if (!raf && !document.hidden) raf = window.setTimeout(frame, 0);
    };

    const unsub = useProgressStore.subscribe((s) => {
      // Spectrum-only updates don't move the clock.
      if (
        s.currentTime === base.currentTime &&
        s.duration === base.duration &&
        s.isPlaying === base.isPlaying &&
        s.isBuffering === base.isBuffering
      ) {
        return;
      }
      base = s;
      baseAt = performance.now();
      kick();
    });
    const onVis = () => {
      if (!document.hidden) kick();
    };
    document.addEventListener("visibilitychange", onVis);
    kick();
    return () => {
      unsub();
      document.removeEventListener("visibilitychange", onVis);
      if (raf) clearTimeout(raf);
    };
  }, [enabled]);
}
