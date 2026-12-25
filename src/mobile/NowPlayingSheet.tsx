import React, { useEffect, useRef } from "react";
import { AnimatePresence, motion, useDragControls, type PanInfo } from "motion/react";
import {
  AlignLeft,
  ChevronDown,
  Heart,
  ListMusic,
  MicVocal,
  Loader2,
  MoreVertical,
  Moon,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useProgressStore } from "../store/useProgressStore";
import { formatTime } from "../lib/format";
import { Img } from "./components";
import { LiveLine, LiveMeter } from "../components/Live";
import { pokePulse } from "../lib/pulse";
import { useSmoothProgress } from "./progress";
import { useBackLayer } from "./backStack";
import { useStrings } from "./strings";
import { RoomChip } from "../social/RoomChip";

interface Props {
  open: boolean;
  onClose: () => void;
  lyricsMode: boolean;
  setLyricsMode: (v: boolean) => void;
  onQueue: () => void;
  onSleep: () => void;
  onEq: () => void;
}

export const NowPlayingSheet: React.FC<Props> = (props) => {
  const { open, onClose, lyricsMode, setLyricsMode } = props;
  // Order matters: the sheet's history entry goes under the lyrics one.
  useBackLayer(open, onClose);
  useBackLayer(open && lyricsMode, () => setLyricsMode(false));

  return (
    <AnimatePresence>
      {open && <PlayerBody key="player" {...props} />}
    </AnimatePresence>
  );
};

const PlayerBody: React.FC<Props> = ({ onClose, lyricsMode, setLyricsMode, onQueue, onSleep, onEq }) => {
  const { t, m } = useStrings();
  const track = useAppStore((s) => s.playback.track);
  const accent = useAppStore((s) => s.playback.accentRgb);
  const shuffle = useAppStore((s) => s.playback.shuffle);
  const repeatMode = useAppStore((s) => s.playback.repeatMode);
  const isFav = useAppStore((s) => !!track && s.favoriteIds.has(track.id));
  const sleepOn = useAppStore((s) => s.sleepTimerEndMs !== null || s.sleepAtTrackEnd);
  const eqOn = useAppStore((s) => s.settings.equalizer.enabled);
  const store = useAppStore.getState;
  const isPlaying = useProgressStore((s) => s.isPlaying);
  const isBuffering = useProgressStore((s) => s.isBuffering);
  const drag = useDragControls();

  // Swipe down from the header / artwork; buttons there stay plain taps.
  const startDrag = (e: React.PointerEvent) => {
    if (!(e.target as HTMLElement).closest("button")) drag.start(e);
  };

  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.y > 120 || info.velocity.y > 600) onClose();
  };

  const [r, g, b] = accent ?? [80, 80, 100];

  return (
    <motion.div
      className="m-player"
      style={{
        background: `linear-gradient(180deg, rgb(${r} ${g} ${b} / 0.55) 0%, rgb(${r} ${g} ${b} / 0.18) 42%, transparent 78%), var(--bg-base)`,
      }}
      initial={{ y: "100%" }}
      animate={{ y: 0 }}
      exit={{ y: "100%" }}
      transition={{ type: "tween", duration: 0.28, ease: [0.2, 0.8, 0.2, 1] }}
      drag="y"
      dragControls={drag}
      dragListener={false}
      dragConstraints={{ top: 0, bottom: 0 }}
      dragElastic={{ top: 0, bottom: 1 }}
      onDragEnd={onDragEnd}
    >
      <div className="m-player-top" onPointerDown={startDrag}>
        <button className="m-icon-btn" aria-label={m.minimize} onClick={onClose}>
          <ChevronDown size={26} />
        </button>
        <div className="m-player-top-label">{lyricsMode ? t.navLyrics : m.nowPlayingFrom}</div>
        <button
          className="m-icon-btn"
          aria-label={m.more}
          disabled={!track}
          onClick={() => track && store().openContextMenu(0, 0, track)}
        >
          <MoreVertical size={22} />
        </button>
      </div>

      {lyricsMode ? (
        <LyricsPanel />
      ) : (
        <div className="m-player-art-wrap" onPointerDown={startDrag}>
          <Img src={track?.thumbnail} size={720} className="m-player-art" eager />
          <LiveMeter className="m-player-meter" hang gap={4} bar={4} />
        </div>
      )}

      <div className="m-player-meta">
        <div className="m-player-text">
          <div className="m-player-title">{track?.title ?? t.nothingPlaying}</div>
          <div
            className="m-player-artist"
            onClick={() => {
              if (track?.artistId) {
                onClose();
                void store().openCollection(track.artistId, "artist");
              }
            }}
          >
            {track?.artist ?? t.nothingPlayingSub}
          </div>
          <RoomChip />
        </div>
        <button
          className={`m-icon-btn m-like ${isFav ? "on" : ""}`}
          aria-label={isFav ? t.removeFavorite : t.toggleFavorite}
          disabled={!track}
          onClick={() => track && void store().toggleFavorite(track)}
        >
          <Heart size={24} fill={isFav ? "currentColor" : "none"} />
        </button>
      </div>

      <SeekBar fallbackDuration={track?.durationSec ?? 0} />

      <div className="m-player-controls">
        <button
          className={`m-icon-btn ${shuffle ? "on" : ""}`}
          aria-label={t.tipShuffle}
          onClick={() => store().toggleShuffle()}
        >
          <Shuffle size={22} />
        </button>
        <button className="m-icon-btn big" aria-label={t.tipPrev} onClick={() => void store().prevTrack()}>
          <SkipBack size={30} fill="currentColor" />
        </button>
        <button
          className={`m-play-btn ${isPlaying ? "" : "paused"}`}
          aria-label={isPlaying ? t.tipPause : t.tipPlay}
          onClick={() => void store().togglePlay()}
        >
          {isBuffering ? (
            <Loader2 size={30} className="spin" />
          ) : isPlaying ? (
            <Pause size={32} fill="currentColor" />
          ) : (
            <Play size={32} fill="currentColor" style={{ marginLeft: 3 }} />
          )}
        </button>
        <button className="m-icon-btn big" aria-label={t.tipNext} onClick={() => void store().nextTrack()}>
          <SkipForward size={30} fill="currentColor" />
        </button>
        <button
          className={`m-icon-btn ${repeatMode !== "off" ? "on" : ""}`}
          aria-label={
            repeatMode === "one" ? t.tipRepeatOne : repeatMode === "all" ? t.tipRepeatAll : t.tipRepeatOff
          }
          onClick={() => store().cycleRepeat()}
        >
          {repeatMode === "one" ? <Repeat1 size={22} /> : <Repeat size={22} />}
        </button>
      </div>

      <div className="m-player-actions">
        <button className={`m-pill ${lyricsMode ? "on" : ""}`} aria-label={m.lyricsShort} onClick={() => setLyricsMode(!lyricsMode)}>
          <AlignLeft size={18} /> <span className="m-pill-label">{m.lyricsShort}</span>
        </button>
        <button className="m-pill icon" aria-label={t.karaoke} onClick={() => store().setKaraokeOpen(true)}>
          <MicVocal size={18} />
        </button>
        <button className="m-pill" aria-label={m.queueShort} onClick={onQueue}>
          <ListMusic size={18} /> <span className="m-pill-label">{m.queueShort}</span>
        </button>
        <button className={`m-pill icon ${sleepOn ? "on" : ""}`} aria-label={t.sleepTimer} onClick={onSleep}>
          <Moon size={18} />
        </button>
        <button className={`m-pill icon ${eqOn ? "on" : ""}`} aria-label={m.eqTitle} onClick={onEq}>
          <SlidersHorizontal size={18} />
        </button>
      </div>
    </motion.div>
  );
};

/** Touch-draggable seek bar; drawn as the living line, not from React state. */
const SeekBar: React.FC<{ fallbackDuration: number }> = ({ fallbackDuration }) => {
  const { t } = useStrings();
  const railRef = useRef<HTMLDivElement | null>(null);
  const hitRef = useRef<HTMLDivElement | null>(null);
  const played = useRef(0);
  const curRef = useRef<HTMLSpanElement | null>(null);
  const durRef = useRef<HTMLSpanElement | null>(null);
  /** Fraction while the finger is down (and shortly after, until the player catches up). */
  const dragFrac = useRef<number | null>(null);
  const holdTimer = useRef<number | null>(null);
  const lastText = useRef({ cur: "", dur: "" });

  const durationNow = () => useProgressStore.getState().duration || fallbackDuration;

  const paint = (time: number, duration: number) => {
    const frac = duration > 0 ? Math.max(0, Math.min(1, time / duration)) : 0;
    if (frac !== played.current) {
      played.current = frac;
      pokePulse();
    }
    const cur = formatTime(time);
    const dur = formatTime(duration);
    if (cur !== lastText.current.cur && curRef.current) curRef.current.textContent = cur;
    if (dur !== lastText.current.dur && durRef.current) durRef.current.textContent = dur;
    if (cur !== lastText.current.cur || dur !== lastText.current.dur) {
      const slider = hitRef.current;
      slider?.setAttribute("aria-valuemax", String(Math.round(duration)));
      slider?.setAttribute("aria-valuenow", String(Math.round(Math.min(time, duration))));
      slider?.setAttribute("aria-valuetext", `${cur} / ${dur}`);
    }
    lastText.current = { cur, dur };
  };

  useSmoothProgress((time, duration) => {
    if (dragFrac.current !== null) return;
    paint(time, duration || fallbackDuration);
  });

  useEffect(
    () => () => {
      if (holdTimer.current) window.clearTimeout(holdTimer.current);
    },
    []
  );

  const fracAt = (clientX: number) => {
    const rect = railRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const update = (clientX: number) => {
    const d = durationNow();
    dragFrac.current = fracAt(clientX);
    paint(dragFrac.current * d, d);
  };

  return (
    <div className="m-seek">
      <div
        ref={hitRef}
        className="m-seek-hit"
        role="slider"
        tabIndex={0}
        aria-label={t.tipSeek}
        aria-valuemin={0}
        aria-valuenow={0}
        onKeyDown={(e) => {
          const by = e.key === "ArrowRight" || e.key === "ArrowUp" ? 5 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -5 : 0;
          const length = durationNow();
          if (!by || !(length > 0)) return;
          e.preventDefault();
          const to = Math.max(0, Math.min(length, useProgressStore.getState().currentTime + by));
          void useAppStore.getState().seekTo(to);
        }}
        onPointerDown={(e) => {
          if (holdTimer.current) window.clearTimeout(holdTimer.current);
          e.currentTarget.setPointerCapture(e.pointerId);
          e.currentTarget.classList.add("dragging");
          update(e.clientX);
        }}
        onPointerMove={(e) => {
          if (dragFrac.current !== null && e.currentTarget.hasPointerCapture(e.pointerId)) update(e.clientX);
        }}
        onPointerUp={(e) => {
          e.currentTarget.classList.remove("dragging");
          const frac = dragFrac.current;
          if (frac === null) return;
          const d = durationNow();
          if (d > 0) void useAppStore.getState().seekTo(frac * d);
          // Keep showing the new spot until the player reports it.
          holdTimer.current = window.setTimeout(() => {
            dragFrac.current = null;
          }, 700);
        }}
        onPointerCancel={(e) => {
          e.currentTarget.classList.remove("dragging");
          dragFrac.current = null;
        }}
      >
        <div ref={railRef} className="m-seek-rail">
          <LiveLine fraction={() => played.current} rise={22} />
        </div>
      </div>
      <div className="m-seek-times">
        <span ref={curRef}>0:00</span>
        <span ref={durRef}>0:00</span>
      </div>
    </div>
  );
};

const LyricsPanel: React.FC = () => {
  const { t, m } = useStrings();
  const lyrics = useAppStore((s) => s.lyrics);
  const loading = useAppStore((s) => s.lyricsLoading);
  const active = useAppStore((s) => s.activeLyricIndex);
  const seekTo = useAppStore((s) => s.seekTo);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const box = boxRef.current;
    const el = box?.querySelector<HTMLElement>(".m-lyric.active");
    if (!box || !el) return;
    const top = el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2;
    box.scrollTo({ top, behavior: "smooth" });
  }, [active, lyrics]);

  let body: React.ReactNode;
  if (loading) body = <div className="m-lyrics-note">{t.lyricsLoading}</div>;
  else if (lyrics?.synced?.length) {
    body = lyrics.synced.map((line, idx) => (
      <button
        key={`${line.timeMs}_${idx}`}
        className={`m-lyric ${idx === active ? "active" : ""} ${idx < active ? "past" : ""}`}
        onClick={() => void seekTo(line.timeMs / 1000)}
      >
        {line.text || "♪"}
      </button>
    ));
  } else if (lyrics?.plain) body = <div className="m-lyrics-plain">{lyrics.plain}</div>;
  else if (lyrics?.instrumental) body = <div className="m-lyrics-note">{t.instrumentalTitle}</div>;
  else
    body = (
      <div className="m-lyrics-note">
        <div>{t.noLyricsTitle}</div>
        <div className="m-muted">{t.noLyricsSub}</div>
      </div>
    );

  return (
    <div ref={boxRef} className="m-lyrics" aria-label={m.nowPlayingFrom}>
      {body}
    </div>
  );
};
