import React, { useRef } from "react";
import { X, Music2, MicVocal } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../../i18n/translations";
import { useLyricAutoScroll } from "../../lib/useLyricAutoScroll";
import { useVoice } from "../Live";

export const LyricsView: React.FC = () => {
  const {
    playback,
    settings,
    lyrics,
    lyricsLoading,
    activeLyricIndex,
    seekTo,
    goBack,
  } = useAppStore(
    useShallow((s) => ({
      playback: s.playback,
      settings: s.settings,
      lyrics: s.lyrics,
      lyricsLoading: s.lyricsLoading,
      activeLyricIndex: s.activeLyricIndex,
      seekTo: s.seekTo,
      goBack: s.goBack,
    }))
  );
  const t = useT(settings.language);
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useLyricAutoScroll(activeRef, activeLyricIndex);
  useVoice(activeRef);

  const track = playback.track;

  return (
    <div style={{ maxWidth: 780, margin: "0 auto" }}>
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          paddingBottom: 18,
          marginBottom: 14,
          borderBottom: "1px solid var(--hairline)",
        }}
      >
        <div>
          <h1 style={{ fontSize: 26, fontWeight: 800, letterSpacing: "-0.03em" }}>
            {track ? track.title : t.navLyrics}
          </h1>
          {track && (
            <div style={{ fontSize: 13.5, color: "var(--text-secondary)", marginTop: 4 }}>
              {track.artist}
              {lyrics?.synced?.length ? ` · ${t.syncedLyricsBadge}` : ""}
            </div>
          )}
        </div>
        <div style={{ display: "flex", gap: 8, flex: "none" }}>
          {track && (
            <button
              className="icon-btn"
              onClick={() => useAppStore.getState().setKaraokeOpen(true)}
              title={`${t.karaoke} (K)`}
              aria-label={t.karaoke}
            >
              <MicVocal size={18} />
            </button>
          )}
          <button className="icon-btn" onClick={goBack} title={t.tipClose} aria-label={t.tipClose}>
            <X size={18} />
          </button>
        </div>
      </div>

      {!track ? (
        <div style={{ padding: "88px 0", textAlign: "center", color: "var(--text-muted)" }}>
          <Music2 size={36} strokeWidth={1.5} style={{ marginBottom: 10, opacity: 0.45 }} />
          <div>{t.nothingPlaying}</div>
        </div>
      ) : lyricsLoading ? (
        <div style={{ padding: "50px 0", color: "var(--text-secondary)", fontSize: 15 }}>
          {t.lyricsLoading}
        </div>
      ) : lyrics?.synced?.length ? (
        <div className="lyrics-list">
          {lyrics.synced.map((line, idx) => {
            const isActive = idx === activeLyricIndex;
            return (
              <button
                key={`${line.timeMs}_${idx}`}
                ref={isActive ? activeRef : null}
                className={`lyric-row ${isActive ? "active" : ""}`}
                style={{ fontSize: 26 }}
                onClick={() => void seekTo(line.timeMs / 1000)}
              >
                {line.text || "♪"}
              </button>
            );
          })}
        </div>
      ) : lyrics?.plain ? (
        <pre
          style={{
            whiteSpace: "pre-wrap",
            fontFamily: "inherit",
            fontSize: 18,
            lineHeight: 1.85,
            color: "var(--text-secondary)",
          }}
        >
          {lyrics.plain}
        </pre>
      ) : (
        <div style={{ padding: "70px 0", textAlign: "center", color: "var(--text-muted)" }}>
          <div style={{ fontSize: 17, fontWeight: 700, color: "var(--text-primary)" }}>
            {lyrics?.instrumental ? t.instrumentalTitle : t.noLyricsTitle}
          </div>
          <div style={{ fontSize: 13.5, marginTop: 6 }}>{t.noLyricsSub}</div>
        </div>
      )}
    </div>
  );
};
