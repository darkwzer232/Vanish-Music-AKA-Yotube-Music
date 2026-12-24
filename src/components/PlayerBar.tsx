import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Repeat1,
  Heart,
  AlignLeft,
  MicVocal,
  ListMusic,
  Volume2,
  Volume1,
  VolumeX,
  Moon,
  Gauge,
  Loader2,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useProgressStore } from "../store/useProgressStore";
import { useT } from "../i18n/translations";
import { formatTime } from "../lib/format";
import { Artwork } from "./Artwork";
import { ScrubBar } from "./ScrubBar";
import { isMobile } from "../lib/platform";
import { useDismiss } from "../lib/useDismiss";
import { RoomChip } from "../social/RoomChip";
import { useLens } from "./Glass";

export const PlayerBar: React.FC = () => {
  const lens = useLens<HTMLElement>(30, 56);
  const {
    playback,
    settings,
    activeTab,
    queueOpen,
    eqOpen,
    sleepTimerEndMs,
    sleepAtTrackEnd,
    setTab,
    setQueueOpen,
    setEqOpen,
    togglePlay,
    nextTrack,
    prevTrack,
    seekTo,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    toggleFavorite,
    setPlaybackRate,
    setSleepTimer,
  } = useAppStore(
    useShallow((s) => ({
      playback: s.playback,
      settings: s.settings,
      activeTab: s.activeTab,
      queueOpen: s.queueOpen,
      eqOpen: s.eqOpen,
      sleepTimerEndMs: s.sleepTimerEndMs,
      sleepAtTrackEnd: s.sleepAtTrackEnd,
      setTab: s.setTab,
      setQueueOpen: s.setQueueOpen,
      setEqOpen: s.setEqOpen,
      togglePlay: s.togglePlay,
      nextTrack: s.nextTrack,
      prevTrack: s.prevTrack,
      seekTo: s.seekTo,
      setVolume: s.setVolume,
      toggleMute: s.toggleMute,
      toggleShuffle: s.toggleShuffle,
      cycleRepeat: s.cycleRepeat,
      toggleFavorite: s.toggleFavorite,
      setPlaybackRate: s.setPlaybackRate,
      setSleepTimer: s.setSleepTimer,
    }))
  );
  const t = useT(settings.language);
  // Only the two flags the transport button needs: the 450 ms time/spectrum ticks no longer
  // re-render the whole bar (all icons, menus, volume) — that lives in <SeekLine/> now.
  const { isPlaying: isPlayingNow, isBuffering: isBufferingNow } = useProgressStore(
    useShallow((s) => ({ isPlaying: s.isPlaying, isBuffering: s.isBuffering }))
  );
  const [showSleep, setShowSleep] = useState(false);
  const sleepRef = useRef<HTMLDivElement | null>(null);
  const closeSleep = useCallback(() => setShowSleep(false), []);
  // Also closes on a tap outside: leaving with the mouse keeps it open.
  useDismiss(sleepRef, showSleep, closeSleep);
  const volWrapRef = useRef<HTMLDivElement | null>(null);
  const volumeRef = useRef(playback.volume);
  volumeRef.current = playback.volume;

  // React registers onWheel as a passive listener, so e.preventDefault() was ignored there
  // (page scrolled while changing volume + console warning). Use a native non-passive one.
  useEffect(() => {
    const el = volWrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      void setVolume(volumeRef.current + (e.deltaY < 0 ? 5 : -5));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [setVolume]);

  const track = playback.track;
  const rates = [0.75, 1.0, 1.25, 1.5];

  const cycleRate = () => {
    const idx = rates.findIndex((r) => Math.abs(r - playback.playbackRate) < 0.05);
    void setPlaybackRate(rates[(idx + 1) % rates.length]);
  };

  // Phones: the mini player grows into the full controls on the Now Playing and Lyrics screens.
  // The user can fold it back into the mini player; the choice is remembered.
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("vanish.playerCollapsed") === "1");
  const toggleCollapsed = () => {
    setCollapsed((c) => {
      localStorage.setItem("vanish.playerCollapsed", c ? "0" : "1");
      return !c;
    });
  };
  const canExpand = isMobile && (activeTab === "now-playing" || activeTab === "lyrics");
  const expanded = canExpand && !collapsed;

  return (
    <footer ref={lens} className={`player-bar${expanded ? " expanded" : ""}${canExpand ? " has-handle" : ""}`}>
      {canExpand && (
        <button
          className="player-handle"
          onClick={toggleCollapsed}
          aria-label={expanded ? "Свернуть" : "Развернуть"}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
        </button>
      )}
      {/* Left: Track Info */}
      <div className="player-left">
        {track ? (
          <>
            <div
              className="player-cover"
              onClick={() => setTab("now-playing")}
              title={t.navNowPlaying}
            >
              <Artwork src={track.thumbnail} alt={track.title} iconSize={18} />
            </div>
            <div className="item-info">
              <div
                className="item-title"
                onClick={() => setTab("now-playing")}
                style={{ cursor: "pointer" }}
              >
                {track.title}
              </div>
              <div className="item-sub">
                {track.artist}
                {track.year ? ` · ${track.year}` : ""}
              </div>
              <RoomChip />
            </div>
            <motion.button
              whileTap={{ scale: 0.78 }}
              className={`icon-btn ${playback.isFavorite ? "liked" : ""}`}
              onClick={() => void toggleFavorite(track)}
              title={playback.isFavorite ? t.removeFavorite : t.toggleFavorite}
            >
              <Heart size={16} fill={playback.isFavorite ? "currentColor" : "none"} />
            </motion.button>
          </>
        ) : (
          <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
            <div className="player-cover">
              <Artwork src={null} iconSize={18} />
            </div>
            <div className="item-info">
              <div className="item-title" style={{ color: "var(--text-secondary)" }}>
                {t.nothingPlaying}
              </div>
              <div className="item-sub">{t.nothingPlayingSub}</div>
              <RoomChip />
            </div>
          </div>
        )}
      </div>

      {/* Center: Transport + Precision ScrubBar */}
      <div className="player-center">
        <div className="transport">
          <button
            className={`icon-btn ${playback.shuffle ? "liked" : ""}`}
            onClick={toggleShuffle}
            title={t.tipShuffle}
            aria-label={t.tipShuffle}
            aria-pressed={playback.shuffle}
          >
            <Shuffle size={15} />
          </button>
          <button className="icon-btn" onClick={() => void prevTrack()} title={t.tipPrev} aria-label={t.tipPrev}>
            <SkipBack size={17} />
          </button>
          <motion.button
            whileTap={{ scale: 0.9 }}
            className={`play-btn ${isPlayingNow ? "" : "paused"}`}
            onClick={() => void togglePlay()}
            title={isPlayingNow ? t.tipPause : t.tipPlay}
            aria-label={isPlayingNow ? t.tipPause : t.tipPlay}
          >
            {isBufferingNow ? (
              <Loader2 size={17} className="spin" />
            ) : isPlayingNow ? (
              <Pause size={17} fill="currentColor" />
            ) : (
              <Play size={17} fill="currentColor" style={{ marginLeft: 2 }} />
            )}
          </motion.button>
          <button className="icon-btn" onClick={() => void nextTrack()} title={t.tipNext} aria-label={t.tipNext}>
            <SkipForward size={17} />
          </button>
          <button
            className={`icon-btn ${playback.repeatMode !== "off" ? "liked" : ""}`}
            aria-pressed={playback.repeatMode !== "off"}
            onClick={cycleRepeat}
            title={playback.repeatMode === "one" ? t.tipRepeatOne : playback.repeatMode === "all" ? t.tipRepeatAll : t.tipRepeatOff}
            aria-label={playback.repeatMode === "one" ? t.tipRepeatOne : playback.repeatMode === "all" ? t.tipRepeatAll : t.tipRepeatOff}
          >
            {playback.repeatMode === "one" ? <Repeat1 size={15} /> : <Repeat size={15} />}
          </button>
        </div>

        <SeekLine
          seekTo={seekTo}
          playbackRate={playback.playbackRate}
          fallbackDuration={track?.durationSec || 0}
          trackId={track?.id ?? null}
        />
      </div>

      {/* Right: Lyrics, Queue, Speed, Sleep, Volume */}
      <div className="player-right">
        <button
          className={`icon-btn ${activeTab === "lyrics" ? "liked" : ""}`}
          onClick={() => setTab(activeTab === "lyrics" ? "now-playing" : "lyrics")}
          title={t.navLyrics}
        >
          <AlignLeft size={16} />
        </button>

        <button
          className="icon-btn"
          onClick={() => useAppStore.getState().setKaraokeOpen(true)}
          title={`${t.karaoke} (K)`}
          aria-label={t.karaoke}
        >
          <MicVocal size={16} />
        </button>

        <button
          className={`icon-btn ${eqOpen || settings.equalizer?.enabled ? "liked" : ""}`}
          onClick={() => setEqOpen(!eqOpen)}
          title={t.tipEqualizer}
        >
          <SlidersHorizontal size={15} />
        </button>

        <button
          className={`icon-btn ${queueOpen ? "liked" : ""}`}
          onClick={() => setQueueOpen(!queueOpen)}
          title={t.queueTitle}
        >
          <ListMusic size={16} />
        </button>

        <button
          className="icon-btn"
          onClick={cycleRate}
          title={`${t.speed}: ${playback.playbackRate}x`}
          style={{ fontSize: 11, fontWeight: 700, width: 32 }}
        >
          {playback.playbackRate === 1 ? <Gauge size={15} /> : `${playback.playbackRate}x`}
        </button>

        <div style={{ position: "relative" }} ref={sleepRef}>
          <button
            className={`icon-btn ${sleepTimerEndMs || sleepAtTrackEnd ? "liked" : ""}`}
            onClick={() => setShowSleep((v) => !v)}
            title={t.sleepTimer}
          >
            <Moon size={15} />
          </button>
          <AnimatePresence>
            {showSleep && (
              <motion.div
                className="context-menu"
                style={{ position: "absolute", bottom: 40, right: 0, minWidth: 162 }}
                initial={{ opacity: 0, y: 6, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.96 }}
                transition={{ duration: 0.14 }}
              >
                {[
                  { label: t.sleepOff, val: null as number | "end" | null },
                  { label: `15 ${t.minutesShort}`, val: 15 },
                  { label: `30 ${t.minutesShort}`, val: 30 },
                  { label: `60 ${t.minutesShort}`, val: 60 },
                  { label: t.sleepEndOfTrack, val: "end" as const },
                ].map((opt) => (
                  <button
                    key={String(opt.val)}
                    className="context-item"
                    onClick={() => {
                      setSleepTimer(opt.val);
                      setShowSleep(false);
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div className="vol-wrap" ref={volWrapRef}>
          <button
            className="icon-btn"
            onClick={() => void toggleMute()}
            title={playback.muted ? t.tipUnmute : t.tipMute}
            aria-label={playback.muted ? t.tipUnmute : t.tipMute}
            aria-pressed={playback.muted}
          >
            {playback.muted || playback.volume === 0 ? (
              <VolumeX size={16} />
            ) : playback.volume < 50 ? (
              <Volume1 size={16} />
            ) : (
              <Volume2 size={16} />
            )}
          </button>
          <ScrubBar
            value={playback.muted ? 0 : playback.volume}
            max={100}
            step={5}
            ariaLabel={t.tipVolume}
            formatValue={(v) => `${Math.round(v)}%`}
            onChange={(v) => void setVolume(v)}
          />
        </div>
      </div>
    </footer>
  );
};

interface SeekLineProps {
  seekTo: (sec: number) => Promise<void>;
  playbackRate: number;
  fallbackDuration: number;
  trackId: string | null;
}

/**
 * Isolated progress line. Between engine ticks (~450 ms) the clock is interpolated by a
 * 4 Hz timer (a per-frame rAF loop kept the WebView and the GPU process rendering at 60 fps
 * for a line that moves a few pixels a second) that writes the fill width and the time text straight to the DOM:
 * the old 100 ms setState re-rendered the line (and ScrubBar) 10x a second. The loop stops
 * while paused, buffering, scrubbing or when the app is in the background.
 */
/** Progress line refresh interval: well under 1 px per step on a normal-width bar. */
const TICK_MS = 250;

const SeekLine: React.FC<SeekLineProps> = React.memo(
  ({ seekTo, playbackRate, fallbackDuration, trackId }) => {
    const { currentTime, duration: tickDuration, isPlaying, isBuffering } = useProgressStore(
      useShallow((s) => ({
        currentTime: s.currentTime,
        duration: s.duration,
        isPlaying: s.isPlaying,
        isBuffering: s.isBuffering,
      }))
    );
    const [smoothTime, setSmoothTime] = useState(currentTime);
    const isScrubbingRef = useRef(false);
    const seekLockUntilRef = useRef(0);
    /** Last known position and when it was known: the rAF clock extrapolates from it. */
    const baseRef = useRef({ time: currentTime, at: performance.now() });
    const fillRef = useRef<HTMLDivElement | null>(null);
    const timeRef = useRef<HTMLSpanElement | null>(null);
    const duration = tickDuration || fallbackDuration || 0;
    const seekLabel = useT(useAppStore((s) => s.settings.language)).tipSeek;

    const setBase = (time: number) => {
      baseRef.current = { time, at: performance.now() };
      setSmoothTime(time);
    };

    // New track: drop any pending seek lock so the clock snaps to the new position immediately
    useEffect(() => {
      seekLockUntilRef.current = 0;
    }, [trackId]);

    // Sync from engine (never fights an active drag or a just-committed seek)
    useEffect(() => {
      if (isScrubbingRef.current || Date.now() < seekLockUntilRef.current) return;
      setBase(currentTime);
    }, [currentTime]);

    // Smoothly interpolate between engine ticks
    useEffect(() => {
      if (!isPlaying || isBuffering) return;
      const rate = playbackRate || 1;
      // Restart from the position shown now (resume / rate change).
      baseRef.current = { ...baseRef.current, at: performance.now() };
      let raf = 0;
      let lastText = "";
      const clockNow = () => {
        const { time, at } = baseRef.current;
        const t = time + ((performance.now() - at) / 1000) * rate;
        return duration > 0 ? Math.min(duration, t) : t;
      };
      const frame = () => {
        raf = window.setTimeout(frame, TICK_MS);
        if (isScrubbingRef.current) return;
        const t = clockNow();
        const fill = fillRef.current;
        if (fill) fill.style.width = `${Math.max(0, Math.min(100, (t / Math.max(1, duration)) * 100))}%`;
        const text = formatTime(t);
        // Write into React's own text node so its next render stays consistent.
        const node = timeRef.current?.firstChild;
        if (node && text !== lastText) {
          node.nodeValue = text;
          lastText = text;
        }
      };
      const start = () => {
        if (!raf && !document.hidden) raf = window.setTimeout(frame, 0);
      };
      const stop = () => {
        clearTimeout(raf);
        raf = 0;
      };
      const onVisibility = () => (document.hidden ? stop() : start());
      document.addEventListener("visibilitychange", onVisibility);
      start();
      return () => {
        stop();
        document.removeEventListener("visibilitychange", onVisibility);
        // Keep the time played so far (pause, rate or duration change).
        if (!isScrubbingRef.current) baseRef.current = { time: clockNow(), at: performance.now() };
      };
    }, [isPlaying, isBuffering, duration, playbackRate]);

    return (
      <div className="seek-line">
        <span className="time-txt" ref={timeRef}>
          {formatTime(smoothTime)}
        </span>
        <ScrubBar
          value={Math.min(smoothTime, Math.max(1, duration))}
          max={Math.max(1, duration)}
          step={5}
          ariaLabel={seekLabel}
          formatValue={formatTime}
          fillRef={fillRef}
          live
          onDragStateChange={(d) => {
            isScrubbingRef.current = d;
          }}
          onChange={(sec) => {
            setSmoothTime(sec);
          }}
          onCommit={(sec) => {
            setBase(sec);
            seekLockUntilRef.current = Date.now() + 1200;
            void seekTo(sec);
          }}
          showTimeTooltip
        />
        <span className="time-txt right">{formatTime(duration)}</span>
      </div>
    );
  }
);
SeekLine.displayName = "SeekLine";
