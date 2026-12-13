import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Heart,
  AlignLeft,
  Pin,
  Maximize2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { api, DEFAULT_PLAYBACK, DEFAULT_SETTINGS, isElectronEnv } from "../lib/bridge";
import { formatTime } from "../lib/format";
import { useT } from "../i18n/translations";
import { Artwork } from "../components/Artwork";
import { ScrubBar } from "../components/ScrubBar";
import type { AppSettings, PlaybackState, Track } from "../types/music";

interface TickPayload {
  track?: Track | null;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  isBuffering: boolean;
  spectrum: number[];
}

export const DynamicIslandApp: React.FC = () => {
  const [playback, setPlayback] = useState<PlaybackState>(DEFAULT_PLAYBACK);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [toastActive, setToastActive] = useState(false);

  const leaveTimer = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  const lastToastSeq = useRef<number>(0);
  const pointerInside = useRef<boolean>(false);
  const pinnedRef = useRef<boolean>(false);
  const scrubbingRef = useRef<boolean>(false);
  const seekLockUntilRef = useRef<number>(0);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const enterRef = useRef<() => void>(() => {});
  const leaveRef = useRef<() => void>(() => {});

  // Tell the main process where the pill is: it decides click-through by polling the cursor,
  // which keeps working even when Windows drops Electron's mouse-forwarding hook.
  useEffect(() => {
    const el = pillRef.current;
    if (!el) return;
    let raf = 0;
    const report = () => {
      raf = 0;
      const r = el.getBoundingClientRect();
      api.setIslandRect({ x: r.left, y: r.top, width: r.width, height: r.height });
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(report);
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    report();
    const offPointer = api.listenEvent<boolean>("island-pointer", (inside) => {
      if (inside) enterRef.current();
      else leaveRef.current();
    });
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
      offPointer();
    };
  }, []);

  const t = useT(settings.language);
  const expanded = hovered || pinned;

  useEffect(() => {
    pinnedRef.current = pinned;
  }, [pinned]);

  useEffect(() => {
    api.setIslandIgnoreMouse(true);
    let active = true;

    // Register IPC listeners synchronously BEFORE awaiting initial state so zero events are ever missed
    const offPb = api.listenEvent<PlaybackState>("playback-state", (nextPb) => {
      if (!active) return;
      setPlayback(nextPb);
    });
    const offTick = api.listenEvent<TickPayload>("playback-tick", (tick) => {
      if (!active) return;
      let trackChanged = false;
      setPlayback((prev) => {
        const nextTrack = tick.track !== undefined ? tick.track : prev.track;
        if (nextTrack?.id && nextTrack.id !== prev.track?.id) {
          trackChanged = true;
        }
        return {
          ...prev,
          track: nextTrack,
          currentTime:
            scrubbingRef.current || Date.now() < seekLockUntilRef.current
              ? prev.currentTime
              : tick.currentTime,
          duration: tick.duration || nextTrack?.durationSec || prev.duration,
          isPlaying: tick.isPlaying,
          isBuffering: tick.isBuffering,
          spectrum: tick.spectrum,
        };
      });
      if (trackChanged) {
        void api.getPlaybackState().then((fresh) => {
          if (active) setPlayback(fresh);
        });
      }
    });
    const offSet = api.listenEvent<AppSettings>("settings-updated", (nextSt) => {
      if (!active) return;
      setSettings(nextSt);
      setPinned(nextSt.island.pinned);
    });

    void (async () => {
      const [pb, st] = await Promise.all([api.getPlaybackState(), api.getSettings()]);
      if (!active) return;
      setPlayback(pb);
      setSettings(st);
      setPinned(st.island.pinned);
      lastToastSeq.current = pb.toastSeq || 0;
    })();

    // Safety net: if cursor exits the transparent window fast, always collapse & re-enable click-through
    const handleDocLeave = () => {
      pointerInside.current = false;
      if (pinnedRef.current) return;
      if (leaveTimer.current) clearTimeout(leaveTimer.current);
      leaveTimer.current = window.setTimeout(() => {
        if (!pointerInside.current && !pinnedRef.current) {
          setHovered(false);
          api.setIslandIgnoreMouse(true);
        }
      }, 200);
    };
    document.addEventListener("mouseleave", handleDocLeave);

    let previewInt: number | null = null;
    if (!isElectronEnv()) {
      previewInt = window.setInterval(() => {
        setPlayback((prev) => {
          if (!prev.isPlaying) return prev;
          const now = Date.now() * 0.004;
          const spectrum = [0, 1, 2, 3, 4].map((i) =>
            Math.max(0.2, Math.min(0.95, 0.54 + 0.34 * Math.sin(now + i * 1.2)))
          );
          const nextTime = prev.currentTime + 0.4;
          return {
            ...prev,
            currentTime: nextTime > (prev.duration || 214) ? 0 : nextTime,
            spectrum,
          };
        });
      }, 400);
    }

    return () => {
      active = false;
      offPb();
      offTick();
      offSet();
      document.removeEventListener("mouseleave", handleDocLeave);
      if (previewInt) clearInterval(previewInt);
    };
  }, []);

  useEffect(() => {
    if (
      settings.island.autoExpandOnTrackChange &&
      playback.toastSeq > lastToastSeq.current &&
      playback.toastText
    ) {
      lastToastSeq.current = playback.toastSeq;
      setToastActive(true);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToastActive(false), 2200);
    }
  }, [playback.toastSeq, playback.toastText, settings.island.autoExpandOnTrackChange]);

  const handleEnter = () => {
    pointerInside.current = true;
    if (leaveTimer.current) {
      clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
    api.setIslandIgnoreMouse(false);
    setHovered(true);
  };

  const handleLeave = () => {
    pointerInside.current = false;
    if (pinnedRef.current) return;
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    leaveTimer.current = window.setTimeout(() => {
      if (!pointerInside.current && !pinnedRef.current) {
        setHovered(false);
        api.setIslandIgnoreMouse(true);
      }
    }, 220);
  };

  enterRef.current = handleEnter;
  leaveRef.current = handleLeave;

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 5 : -5;
    const nextVol = Math.max(0, Math.min(100, Math.round(playback.volume + delta)));
    setPlayback((p) => ({ ...p, volume: nextVol, muted: nextVol === 0 }));
    void api.setVolume(nextVol);
  };

  const [r, g, b] = playback.accentRgb || [167, 139, 250];
  const track = playback.track;
  const duration = playback.duration || track?.durationSec || 0;
  const spectrum = playback.spectrum?.length
    ? playback.spectrum
    : [0.22, 0.48, 0.34, 0.62, 0.3];

  const isBottom = settings.island.position === "bottom-center";

  const targetSize = expanded
    ? { width: 416, height: 174, borderRadius: 28 }
    : toastActive
      ? { width: 306, height: 40, borderRadius: 999 }
      : { width: 232, height: 36, borderRadius: 999 };

  return (
    <div
      className={`island-stage ${isBottom ? "bottom" : ""}`}
      style={
        {
          "--accent-r": r,
          "--accent-g": g,
          "--accent-b": b,
          "--island-opacity": settings.island.opacity ?? 0.94,
        } as React.CSSProperties
      }
    >
      <motion.div
        ref={pillRef}
        className="island-pill"
        animate={targetSize}
        transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.8 }}
        onPointerEnter={handleEnter}
        onPointerLeave={handleLeave}
        onWheel={handleWheel}
        onClick={() => {
          if (!expanded) handleEnter();
        }}
      >
        <div className="island-ambient-tint" aria-hidden="true" />

        <AnimatePresence mode="wait" initial={false}>
          {!expanded ? (
            <motion.div
              key="compact"
              className="island-compact"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.12 }}
            >
              <div className={`island-mini-art ${playback.isPlaying ? "spinning" : ""}`}>
                <Artwork
                  key={track?.id || "idle"}
                  src={track?.thumbnail || "./logo.svg"}
                  fallbackSrc={
                    track?.id
                      ? `https://i.ytimg.com/vi/${encodeURIComponent(track.id)}/hqdefault.jpg`
                      : "./logo.svg"
                  }
                  iconSize={13}
                />
              </div>

              <div
                className={`island-compact-title ${
                  toastActive && playback.toastText ? "toast" : ""
                }`}
              >
                {toastActive && playback.toastText
                  ? playback.toastText
                  : track
                    ? track.title
                    : t.islandIdle}
              </div>

              {settings.island.showVisualizer && (
                <div className="island-viz" aria-hidden="true">
                  {spectrum.slice(0, 5).map((val, i) => (
                    <span
                      key={i}
                      className="island-viz-bar"
                      style={{
                        height: `${
                          playback.isPlaying ? Math.max(24, Math.round(val * 100)) : 22
                        }%`,
                      }}
                    />
                  ))}
                </div>
              )}
            </motion.div>
          ) : (
            <motion.div
              key="expanded"
              className="island-expanded"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
            >
              <div className="island-top">
                <motion.div
                  className="island-art-lg"
                  animate={{ scale: playback.isPlaying ? 1 : 0.93 }}
                  transition={{ type: "spring", stiffness: 320, damping: 26 }}
                  onClick={() => void api.islandAction("show_main")}
                  title={t.openMainWindow}
                >
                  <Artwork
                    key={track?.id || "idle"}
                    src={track?.thumbnail}
                    fallbackSrc={
                      track?.id
                        ? `https://i.ytimg.com/vi/${encodeURIComponent(track.id)}/hqdefault.jpg`
                        : null
                    }
                    alt={track?.title}
                    iconSize={24}
                  />
                </motion.div>

                <div className="island-meta">
                  <div className="island-title">{track ? track.title : t.islandIdle}</div>
                  <div className="island-artist">{track ? track.artist : t.tagline}</div>

                  {settings.island.showLyrics && (
                    <div className="island-lyric-slot">
                      <AnimatePresence mode="wait">
                        {playback.currentLyric && (
                          <motion.div
                            key={playback.currentLyric}
                            className="island-lyric"
                            initial={{ opacity: 0, y: 4 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -4 }}
                            transition={{ duration: 0.18 }}
                          >
                            ♪ {playback.currentLyric}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  )}
                </div>

                <div className="island-corner">
                  <div className="island-corner-btns">
                    <button
                      className={`island-btn ${pinned ? "active" : ""}`}
                      style={{ width: 25, height: 25 }}
                      onClick={() => {
                        const next = !pinned;
                        setPinned(next);
                        if (!next) {
                          pointerInside.current = false;
                          setHovered(false);
                          api.setIslandIgnoreMouse(true);
                        }
                      }}
                      title={t.islandPinLabel}
                    >
                      <Pin size={12} />
                    </button>
                    <button
                      className="island-btn"
                      style={{ width: 25, height: 25 }}
                      onClick={() => void api.islandAction("show_main")}
                      title={t.openMainWindow}
                    >
                      <Maximize2 size={12} />
                    </button>
                  </div>

                  {settings.island.showVisualizer && (
                    <div className="island-viz">
                      {spectrum.slice(0, 5).map((val, i) => (
                        <span
                          key={i}
                          className="island-viz-bar"
                          style={{
                            height: `${
                              playback.isPlaying ? Math.max(24, Math.round(val * 100)) : 20
                            }%`,
                          }}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="island-seek">
                <span className="island-time">{formatTime(playback.currentTime)}</span>
                <ScrubBar
                  value={Math.min(playback.currentTime, Math.max(1, duration))}
                  max={Math.max(1, duration)}
                  onDragStateChange={(d) => {
                    scrubbingRef.current = d;
                    api.setIslandHold(d);
                  }}
                  onChange={(sec) => {
                    setPlayback((p) => ({ ...p, currentTime: sec }));
                  }}
                  onCommit={(sec) => {
                    seekLockUntilRef.current = Date.now() + 1200;
                    setPlayback((p) => ({ ...p, currentTime: sec }));
                    void api.seekTo(sec);
                  }}
                  showTimeTooltip
                />
                <span className="island-time right">{formatTime(duration)}</span>
              </div>

              <div className="island-controls">
                <motion.button
                  whileTap={{ scale: 0.8 }}
                  className={`island-btn ${playback.isFavorite ? "active" : ""}`}
                  onClick={() => {
                    setPlayback((p) => ({ ...p, isFavorite: !p.isFavorite }));
                    void api.islandAction("toggle_favorite");
                  }}
                  title={t.toggleFavorite}
                >
                  <Heart size={15} fill={playback.isFavorite ? "currentColor" : "none"} />
                </motion.button>

                <div className="island-transport">
                  <motion.button
                    whileTap={{ scale: 0.88 }}
                    className="island-btn"
                    title={t.tipPrev}
                    aria-label={t.tipPrev}
                    onClick={() => void api.islandAction("prev")}
                  >
                    <SkipBack size={16} />
                  </motion.button>
                  <motion.button
                    whileTap={{ scale: 0.9 }}
                    className="island-play"
                    title={playback.isPlaying ? t.tipPause : t.tipPlay}
                    aria-label={playback.isPlaying ? t.tipPause : t.tipPlay}
                    onClick={() => {
                      setPlayback((p) => ({ ...p, isPlaying: !p.isPlaying }));
                      void api.islandAction("play_pause");
                    }}
                  >
                    {playback.isPlaying ? (
                      <Pause size={15} fill="currentColor" />
                    ) : (
                      <Play size={15} fill="currentColor" style={{ marginLeft: 2 }} />
                    )}
                  </motion.button>
                  <motion.button
                    whileTap={{ scale: 0.88 }}
                    className="island-btn"
                    title={t.tipNext}
                    aria-label={t.tipNext}
                    onClick={() => void api.islandAction("next")}
                  >
                    <SkipForward size={16} />
                  </motion.button>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                  <button
                    className="island-btn"
                    onClick={() => void api.islandAction("open_lyrics")}
                    title={t.navLyrics}
                  >
                    <AlignLeft size={14} />
                  </button>
                  <span className="island-vol">
                    {playback.muted || playback.volume === 0 ? (
                      <VolumeX size={11} />
                    ) : (
                      <Volume2 size={11} />
                    )}
                    {playback.muted ? 0 : Math.round(playback.volume)}%
                  </span>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  );
};
