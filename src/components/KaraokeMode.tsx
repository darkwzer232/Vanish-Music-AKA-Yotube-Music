import React, { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Loader2, Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useProgressStore } from "../store/useProgressStore";
import { useT } from "../i18n/translations";
import { isMobile } from "../lib/platform";
import { useBackLayer } from "../mobile/backStack";
import { useSmoothProgress } from "../mobile/progress";
import type { LyricLine } from "../types/music";
import "../styles/karaoke.css";

/** A sung line fills in about this long per character, when the gap to the next line is longer. */
const MS_PER_CHAR = 200;
const MIN_FILL_MS = 1200;
/** Gaps without words longer than this show a "get ready" bar instead of the last line. */
const GAP_MS = 6000;

interface Slot {
  /** Index into the synced lines; -1 = before the first line or a long pause. */
  index: number;
  text: string;
  startMs: number;
  fillMs: number;
  gap: boolean;
}

/** How long the colour sweep of `line` takes: the time until the next line, but not much more
 *  than the words need (the singer stops before a long instrumental gap). */
function fillDuration(lines: LyricLine[], i: number, trackEndMs: number): number {
  const start = lines[i].timeMs;
  const next = i + 1 < lines.length ? lines[i + 1].timeMs : trackEndMs;
  const gap = Math.max(300, next - start);
  const words = Math.max(MIN_FILL_MS, lines[i].text.length * MS_PER_CHAR);
  return Math.min(gap * 0.95, words);
}

/** Which line is sung at `ms`, or a gap slot while nobody sings. */
function slotAt(lines: LyricLine[], ms: number, trackEndMs: number): Slot {
  let i = -1;
  for (let k = 0; k < lines.length && lines[k].timeMs <= ms; k++) i = k;
  const nextStart = i + 1 < lines.length ? lines[i + 1].timeMs : trackEndMs;
  if (i < 0 || !lines[i].text.trim() || (ms - lines[i].timeMs > fillDuration(lines, i, trackEndMs) + 1500 && nextStart - ms > 1500 && nextStart - lines[i].timeMs > GAP_MS)) {
    // A long pause after a sung line starts once that line has finished filling.
    const from = i < 0 ? 0 : lines[i].text.trim() ? lines[i].timeMs + fillDuration(lines, i, trackEndMs) + 1500 : lines[i].timeMs;
    return { index: i, text: "", startMs: from, fillMs: Math.max(300, nextStart - from), gap: true };
  }
  return { index: i, text: lines[i].text, startMs: lines[i].timeMs, fillMs: fillDuration(lines, i, trackEndMs), gap: false };
}

export const KaraokeMode: React.FC = () => {
  const open = useAppStore((s) => s.karaokeOpen);
  const setOpen = useAppStore((s) => s.setKaraokeOpen);
  useBackLayer(open && isMobile, () => setOpen(false));
  if (!open) return null;
  return <KaraokeBody onClose={() => setOpen(false)} />;
};

const KaraokeBody: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const language = useAppStore((s) => s.settings.language);
  const t = useT(language);
  const track = useAppStore((s) => s.playback.track);
  const accent = useAppStore((s) => s.playback.accentRgb);
  const lyrics = useAppStore((s) => s.lyrics);
  const loading = useAppStore((s) => s.lyricsLoading);
  const isPlaying = useProgressStore((s) => s.isPlaying);
  const isBuffering = useProgressStore((s) => s.isBuffering);
  const store = useAppStore.getState;

  const lines = useMemo(() => lyrics?.synced ?? [], [lyrics]);
  const trackEndMs = (track?.durationSec ?? 0) * 1000 || Number.MAX_SAFE_INTEGER;

  // Esc closes; Space / arrows keep working through the app's own shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const [r, g, b] = accent ?? [120, 90, 200];
  const style = { "--k-accent": `rgb(${r} ${g} ${b})`, "--k-accent-rgb": `${r} ${g} ${b}` } as React.CSSProperties;

  return (
    <div className={`karaoke ${isMobile ? "k-mobile" : ""}`} style={style} role="dialog" aria-label={t.karaoke}>
      <div className="k-bg" aria-hidden="true">
        {!isMobile && track?.thumbnail && <img src={track.thumbnail} alt="" />}
      </div>

      <header className="k-top">
        <div className="k-track">
          {track?.thumbnail && <img className="k-thumb" src={track.thumbnail} alt="" />}
          <div className="k-track-text">
            <div className="k-title">{track?.title ?? t.nothingPlaying}</div>
            <div className="k-artist">{track?.artist ?? ""}</div>
          </div>
        </div>
        <span className="k-badge">{t.karaoke}</span>
        <button className="k-btn" onClick={onClose} aria-label={t.tipClose} title={t.tipClose}>
          <X size={22} />
        </button>
      </header>

      <div className="k-stage">
        {!track ? (
          <div className="k-note">{t.nothingPlaying}</div>
        ) : loading ? (
          <div className="k-note">{t.lyricsLoading}</div>
        ) : lines.length ? (
          <KaraokeLines lines={lines} trackEndMs={trackEndMs} playing={isPlaying && !isBuffering} />
        ) : (
          <div className="k-note">
            <div className="k-note-title">{lyrics?.instrumental ? t.instrumentalTitle : t.noLyricsTitle}</div>
            <div className="k-note-sub">{t.karaokeNoSync}</div>
          </div>
        )}
      </div>

      <footer className="k-bottom">
        <KaraokeProgress />
        <div className="k-controls">
          <button className="k-btn" aria-label={t.tipPrev} onClick={() => void store().prevTrack()}>
            <SkipBack size={26} fill="currentColor" />
          </button>
          <button
            className="k-play"
            aria-label={isPlaying ? t.tipPause : t.tipPlay}
            onClick={() => void store().togglePlay()}
          >
            {isBuffering ? (
              <Loader2 size={28} className="spin" />
            ) : isPlaying ? (
              <Pause size={28} fill="currentColor" />
            ) : (
              <Play size={28} fill="currentColor" style={{ marginLeft: 3 }} />
            )}
          </button>
          <button className="k-btn" aria-label={t.tipNext} onClick={() => void store().nextTrack()}>
            <SkipForward size={26} fill="currentColor" />
          </button>
        </div>
      </footer>
    </div>
  );
};

/**
 * The sung line fills with colour from left to right. The sweep is one Web Animation on
 * background-position (no React render per frame); every clock tick only checks that it has
 * not drifted from the player and re-seats it after a seek.
 */
const KaraokeLines: React.FC<{ lines: LyricLine[]; trackEndMs: number; playing: boolean }> = ({
  lines,
  trackEndMs,
  playing,
}) => {
  const seekTo = useAppStore((s) => s.seekTo);
  const [slot, setSlot] = React.useState<Slot>(() =>
    slotAt(lines, useProgressStore.getState().currentTime * 1000, trackEndMs)
  );
  const fillRef = useRef<HTMLSpanElement | null>(null);
  const anim = useRef<Animation | null>(null);
  const slotRef = useRef(slot);
  slotRef.current = slot;

  useEffect(() => {
    setSlot(slotAt(lines, useProgressStore.getState().currentTime * 1000, trackEndMs));
  }, [lines, trackEndMs]);

  // A new slot gets a fresh sweep, started at the right point.
  useLayoutEffect(() => {
    const el = fillRef.current;
    anim.current?.cancel();
    anim.current = null;
    if (!el || typeof el.animate !== "function") return;
    const a = el.animate([{ backgroundPosition: "100% 0" }, { backgroundPosition: "0% 0" }], {
      duration: slot.fillMs,
      fill: "forwards",
      easing: "linear",
    });
    a.currentTime = Math.max(0, useProgressStore.getState().currentTime * 1000 - slot.startMs);
    if (!useProgressStore.getState().isPlaying) a.pause();
    anim.current = a;
    return () => a.cancel();
  }, [slot.index, slot.gap, slot.startMs, slot.fillMs]);

  useEffect(() => {
    const a = anim.current;
    if (!a) return;
    if (playing) a.play();
    else a.pause();
  }, [playing, slot]);

  useSmoothProgress((time) => {
    const ms = time * 1000;
    const cur = slotRef.current;
    const next = slotAt(lines, ms, trackEndMs);
    if (next.index !== cur.index || next.gap !== cur.gap || next.startMs !== cur.startMs) {
      setSlot(next);
      return;
    }
    const a = anim.current;
    if (a && a.currentTime !== null) {
      const want = Math.max(0, ms - cur.startMs);
      if (Math.abs(Number(a.currentTime) - want) > 350) a.currentTime = want;
    }
  });

  const prev = slot.index > 0 ? lines[slot.index - 1] : null;
  const current = slot.index >= 0 ? lines[slot.index] : null;
  const upcoming = useMemo(() => {
    const out: { line: LyricLine; idx: number }[] = [];
    for (let k = slot.index + 1; k < lines.length && out.length < 2; k++) {
      if (lines[k].text.trim()) out.push({ line: lines[k], idx: k });
    }
    return out;
  }, [lines, slot.index]);

  return (
    <div className="k-lines">
      <button
        className="k-line k-prev"
        disabled={!(slot.gap ? current : prev)}
        onClick={() => {
          const l = slot.gap ? current : prev;
          if (l) void seekTo(l.timeMs / 1000);
        }}
      >
        {(slot.gap ? current?.text : prev?.text) || "\u00a0"}
      </button>

      <div className="k-current" key={`${slot.index}-${slot.gap}`}>
        {slot.gap ? (
          <span className="k-ready" aria-hidden="true">
            <span ref={fillRef} className="k-fill k-dots">
              ● ● ●
            </span>
          </span>
        ) : (
          <span ref={fillRef} className="k-fill">
            {slot.text}
          </span>
        )}
      </div>

      {upcoming.map(({ line, idx }, n) => (
        <button
          key={`${idx}`}
          className={`k-line k-next ${n === 1 ? "k-next-2" : ""}`}
          onClick={() => void seekTo(line.timeMs / 1000)}
        >
          {line.text}
        </button>
      ))}
    </div>
  );
};

/** Thin progress line, painted straight to the DOM 4×/s. */
const KaraokeProgress: React.FC = () => {
  const bar = useRef<HTMLDivElement | null>(null);
  useSmoothProgress((time, duration) => {
    const el = bar.current;
    if (el) el.style.transform = `scaleX(${duration > 0 ? Math.min(1, time / duration) : 0})`;
  });
  return (
    <div className="k-progress">
      <div ref={bar} className="k-progress-fill" />
    </div>
  );
};
