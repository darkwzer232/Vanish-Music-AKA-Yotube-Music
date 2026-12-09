import React, { useEffect, useRef, useState } from "react";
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
  ListMusic,
  Volume2,
  Volume1,
  VolumeX,
  Moon,
  Gauge,
  Loader2,
  SlidersHorizontal,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useProgressStore } from "../store/useProgressStore";
import { useT } from "../i18n/translations";
import { formatTime } from "../lib/format";
import { Artwork } from "./Artwork";
import { ScrubBar } from "./ScrubBar";

export const PlayerBar: React.FC = () => {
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
  } = useAppStore();
  const t = useT(settings.language);
  const progress = useProgressStore();
  const [showSleep, setShowSleep] = useState(false);
  const [smoothTime, setSmoothTime] = useState(progress.currentTime);
  const isScrubbingRef = useRef(false);
  const seekLockUntilRef = useRef(0);

  // Sync from engine & smoothly interpolate 10fps between 450ms engine ticks (never fights active drag/seek!)
  useEffect(() => {
    if (isScrubbingRef.current || Date.now() < seekLockUntilRef.current) return;
    setSmoothTime(progress.currentTime);
  }, [progress.currentTime]);

  useEffect(() => {
    if (!progress.isPlaying || progress.isBuffering) return;
    const rate = playback.playbackRate || 1;
    const id = window.setInterval(() => {
      if (isScrubbingRef.current) return;
      setSmoothTime((prev) => {
        const cap = progress.duration || playback.track?.durationSec || 0;
        const next = prev + 0.1 * rate;
        return cap > 0 ? Math.min(cap, next) : next;
      });
    }, 100);
    return () => clearInterval(id);
  }, [progress.isPlaying, progress.isBuffering, progress.duration, playback.playbackRate, playback.track?.durationSec]);

  const track = playback.track;
  const duration = progress.duration || track?.durationSec || 0;
  const isPlayingNow = progress.isPlaying;
  const isBufferingNow = progress.isBuffering;
  const rates = [0.75, 1.0, 1.25, 1.5];

  const cycleRate = () => {
    const idx = rates.findIndex((r) => Math.abs(r - playback.playbackRate) < 0.05);
    void setPlaybackRate(rates[(idx + 1) % rates.length]);
  };

  return (
    <footer className="player-bar">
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
            title="Shuffle"
          >
            <Shuffle size={15} />
          </button>
          <button className="icon-btn" onClick={() => void prevTrack()} title="Previous">
            <SkipBack size={17} />
          </button>
          <motion.button
            whileTap={{ scale: 0.9 }}
            className="play-btn"
            onClick={() => void togglePlay()}
            title="Play / Pause"
          >
            {isBufferingNow ? (
              <Loader2 size={17} className="spin" />
            ) : isPlayingNow ? (
              <Pause size={17} fill="currentColor" />
            ) : (
              <Play size={17} fill="currentColor" style={{ marginLeft: 2 }} />
            )}
          </motion.button>
          <button className="icon-btn" onClick={() => void nextTrack()} title="Next">
            <SkipForward size={17} />
          </button>
          <button
            className={`icon-btn ${playback.repeatMode !== "off" ? "liked" : ""}`}
            onClick={cycleRepeat}
            title="Repeat"
          >
            {playback.repeatMode === "one" ? <Repeat1 size={15} /> : <Repeat size={15} />}
          </button>
        </div>

        <div className="seek-line">
          <span className="time-txt">{formatTime(smoothTime)}</span>
          <ScrubBar
            value={Math.min(smoothTime, Math.max(1, duration))}
            max={Math.max(1, duration)}
            onDragStateChange={(d) => {
              isScrubbingRef.current = d;
            }}
            onChange={(sec) => {
              setSmoothTime(sec);
            }}
            onCommit={(sec) => {
              setSmoothTime(sec);
              seekLockUntilRef.current = Date.now() + 1200;
              void seekTo(sec);
            }}
            showTimeTooltip
          />
          <span className="time-txt right">{formatTime(duration)}</span>
        </div>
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
          className={`icon-btn ${eqOpen || settings.equalizer?.enabled ? "liked" : ""}`}
          onClick={() => setEqOpen(!eqOpen)}
          title={settings.language === "en" ? "Equalizer (E)" : "Эквалайзер (E)"}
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

        <div style={{ position: "relative" }}>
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
                onMouseLeave={() => setShowSleep(false)}
              >
                {[
                  { label: t.sleepOff, val: null as number | "end" | null },
                  { label: "15 min", val: 15 },
                  { label: "30 min", val: 30 },
                  { label: "60 min", val: 60 },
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

        <div
          className="vol-wrap"
          onWheel={(e) => {
            e.preventDefault();
            void setVolume(playback.volume + (e.deltaY < 0 ? 5 : -5));
          }}
        >
          <button className="icon-btn" onClick={() => void toggleMute()} title="Mute">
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
            onChange={(v) => void setVolume(v)}
          />
        </div>
      </div>
    </footer>
  );
};
