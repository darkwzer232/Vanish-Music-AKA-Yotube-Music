import React, { useRef, useState } from "react";
import { motion } from "motion/react";
import { Heart, Radio, AlignLeft, ListMusic, Disc3, Maximize2, MicVocal } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../../i18n/translations";
import { useLyricAutoScroll } from "../../lib/useLyricAutoScroll";
import { Artwork } from "../Artwork";

export const NowPlayingView: React.FC = () => {
  const {
    playback,
    settings,
    lyrics,
    lyricsLoading,
    activeLyricIndex,
    queue,
    queueIndex,
    toggleFavorite,
    startRadioFromTrack,
    seekTo,
    playTrack,
    setTab,
  } = useAppStore(
    useShallow((s) => ({
      playback: s.playback,
      settings: s.settings,
      lyrics: s.lyrics,
      lyricsLoading: s.lyricsLoading,
      activeLyricIndex: s.activeLyricIndex,
      queue: s.queue,
      queueIndex: s.queueIndex,
      toggleFavorite: s.toggleFavorite,
      startRadioFromTrack: s.startRadioFromTrack,
      seekTo: s.seekTo,
      playTrack: s.playTrack,
      setTab: s.setTab,
    }))
  );
  const t = useT(settings.language);
  const [rightPanel, setRightPanel] = useState<"lyrics" | "queue">("lyrics");
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useLyricAutoScroll(activeRef, activeLyricIndex, rightPanel === "lyrics");

  const track = playback.track;

  if (!track) {
    return (
      <div
        style={{
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          color: "var(--text-muted)",
        }}
      >
        <Disc3 size={42} strokeWidth={1.4} style={{ opacity: 0.45 }} />
        <div style={{ fontSize: 17, fontWeight: 700, color: "var(--text-primary)" }}>
          {t.nothingPlaying}
        </div>
        <div style={{ fontSize: 13 }}>{t.nothingPlayingSub}</div>
      </div>
    );
  }

  return (
    <div className="np-layout">
      {/* Pinned Left Artwork Stage with Apple-Music Play/Pause Breathing Scale */}
      <div className="np-left">
        <motion.div
          className="np-art-stage"
          animate={{ scale: playback.isPlaying ? 1 : 0.93 }}
          transition={{ type: "spring", stiffness: 260, damping: 24 }}
        >
          <Artwork src={track.thumbnail} alt={track.title} iconSize={54} />
        </motion.div>

        <div style={{ maxWidth: 360 }}>
          <h1
            style={{
              fontSize: 23,
              fontWeight: 800,
              letterSpacing: "-0.03em",
              lineHeight: 1.2,
            }}
          >
            {track.title}
          </h1>
          <div style={{ fontSize: 14, color: "var(--text-secondary)", marginTop: 5 }}>
            {track.artist}
            {track.album ? ` · ${track.album}` : ""}
            {track.year ? ` · ${track.year}` : ""}
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, maxWidth: 360 }}>
          <button className="btn-ghost" onClick={() => void toggleFavorite(track)}>
            <Heart
              size={15}
              fill={playback.isFavorite ? "var(--accent)" : "none"}
              style={{ color: playback.isFavorite ? "var(--accent)" : undefined }}
            />
            {playback.isFavorite ? t.favoritesTab : t.toggleFavorite}
          </button>
          <button className="btn-ghost" onClick={() => void startRadioFromTrack(track)}>
            <Radio size={15} />
            {t.startRadio}
          </button>
        </div>
      </div>

      {/* Independently Scrollable Right Stage (Tabs Stay Pinned!) */}
      <div className="np-right">
        <div className="np-tabs-bar">
          <div className="seg-tabs">
            <button
              className={`seg-tab ${rightPanel === "lyrics" ? "active" : ""}`}
              onClick={() => setRightPanel("lyrics")}
            >
              <AlignLeft size={13} style={{ marginRight: 6, verticalAlign: "-2px" }} />
              {t.navLyrics}
            </button>
            <button
              className={`seg-tab ${rightPanel === "queue" ? "active" : ""}`}
              onClick={() => setRightPanel("queue")}
            >
              <ListMusic size={13} style={{ marginRight: 6, verticalAlign: "-2px" }} />
              {t.queueTitle} ({queue.length})
            </button>
          </div>

          {rightPanel === "lyrics" && (
            <div style={{ display: "flex", gap: 4, flex: "none" }}>
              <button
                className="icon-btn"
                onClick={() => useAppStore.getState().setKaraokeOpen(true)}
                title={`${t.karaoke} (K)`}
                aria-label={t.karaoke}
              >
                <MicVocal size={15} />
              </button>
              <button
                className="icon-btn"
                onClick={() => setTab("lyrics")}
                title={t.tipFullscreenLyrics}
              >
                <Maximize2 size={15} />
              </button>
            </div>
          )}
        </div>

        <div className="np-scroll">
          {rightPanel === "lyrics" ? (
            <div className="lyrics-list">
              {lyricsLoading && (
                <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>
                  {t.lyricsLoading}
                </div>
              )}
              {!lyricsLoading && lyrics?.synced?.length ? (
                lyrics.synced.map((line, idx) => {
                  const isActive = idx === activeLyricIndex;
                  return (
                    <button
                      key={`${line.timeMs}_${idx}`}
                      ref={isActive ? activeRef : null}
                      className={`lyric-row ${isActive ? "active" : ""}`}
                      onClick={() => void seekTo(line.timeMs / 1000)}
                    >
                      {line.text || "♪"}
                    </button>
                  );
                })
              ) : !lyricsLoading && lyrics?.plain ? (
                <pre
                  style={{
                    whiteSpace: "pre-wrap",
                    fontFamily: "inherit",
                    fontSize: 17,
                    lineHeight: 1.8,
                    color: "var(--text-secondary)",
                  }}
                >
                  {lyrics.plain}
                </pre>
              ) : !lyricsLoading ? (
                <div style={{ padding: "48px 0", color: "var(--text-muted)" }}>
                  <div style={{ fontSize: 16, fontWeight: 700, color: "var(--text-primary)" }}>
                    {lyrics?.instrumental ? t.instrumentalTitle : t.noLyricsTitle}
                  </div>
                  <div style={{ fontSize: 13, marginTop: 6 }}>{t.noLyricsSub}</div>
                </div>
              ) : null}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 3, paddingBottom: 40 }}>
              {queue.map((item, idx) => (
                <div
                  key={`${item.id}_${idx}`}
                  className={`compact-row ${idx === queueIndex ? "playing" : ""}`}
                  onClick={() => void playTrack(item, queue, 0, { queueIndexHint: idx })}
                >
                  <div className="thumb-sm" style={{ width: 42, height: 42 }}>
                    <Artwork src={item.thumbnail} iconSize={15} />
                  </div>
                  <div className="item-info">
                    <div className="item-title">{item.title}</div>
                    <div className="item-sub">{item.artist}</div>
                  </div>
                  {idx === queueIndex && (
                    <div className="mini-eq" style={{ marginRight: 8 }}>
                      <span />
                      <span />
                      <span />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
