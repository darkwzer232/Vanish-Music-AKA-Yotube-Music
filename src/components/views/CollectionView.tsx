import React, { memo } from "react";
import { Play, Shuffle, Heart, Loader2 } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../../i18n/translations";
import { formatTime } from "../../lib/format";
import { SquareShelfCard } from "../TrackCard";
import { Artwork } from "../Artwork";
import type { Track } from "../../types/music";

/**
 * One row. It subscribes only to its own "is current / playing / liked" flags, so a playback
 * tick or a like elsewhere re-renders one or two rows, not the whole (maybe 500-track) list.
 */
const CollectionRow = memo(function CollectionRow({
  track,
  idx,
  tracks,
}: {
  track: Track;
  idx: number;
  tracks: Track[];
}) {
  const isCurrent = useAppStore((s) => s.playback.track?.id === track.id);
  const showEq = useAppStore((s) => s.playback.track?.id === track.id && s.playback.isPlaying);
  const isFav = useAppStore((s) => s.favoriteIds.has(track.id));
  return (
    <div
      className={`track-row ${isCurrent ? "playing" : ""}`}
      onClick={() =>
        void useAppStore.getState().playTrack(track, tracks, 0, {
          disableShuffle: true,
          queueIndexHint: idx,
        })
      }
      onContextMenu={(e) => {
        e.preventDefault();
        useAppStore.getState().openContextMenu(e.clientX, e.clientY, track);
      }}
    >
      <div style={{ textAlign: "center", fontSize: 12, color: "var(--text-muted)" }}>
        {showEq ? (
          <div className="mini-eq">
            <span />
            <span />
            <span />
          </div>
        ) : (
          idx + 1
        )}
      </div>
      <div style={{ width: 40, height: 40, borderRadius: 7, overflow: "hidden" }}>
        <Artwork src={track.thumbnail} iconSize={14} />
      </div>
      <div className="item-info">
        <div className="item-title">{track.title}</div>
        <div className="item-sub">{track.artist}</div>
      </div>
      <div className="item-sub">{track.album || ""}</div>
      <div className="time-txt right">
        {track.durationSec > 0 ? formatTime(track.durationSec) : ""}
      </div>
      <button
        className={`icon-btn ${isFav ? "liked" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          void useAppStore.getState().toggleFavorite(track);
        }}
      >
        <Heart size={14} fill={isFav ? "currentColor" : "none"} />
      </button>
    </div>
  );
});

export const CollectionView: React.FC = () => {
  const { collection, collectionLoading, language, playTrack } = useAppStore(
    useShallow((s) => ({
      collection: s.activeCollection,
      collectionLoading: s.collectionLoading,
      language: s.settings.language,
      playTrack: s.playTrack,
    }))
  );
  // A local playlist is read from the library, so removing / adding tracks (here, from the
  // context menu or from another device) shows up without reopening it.
  const localPlaylist = useAppStore((s) =>
    collection ? s.library.playlists.find((p) => p.id === collection.id) : undefined
  );
  const activeCollection =
    collection && localPlaylist && !(localPlaylist.isYtmSynced && localPlaylist.tracks.length === 0)
      ? {
          ...collection,
          title: localPlaylist.name,
          tracks: localPlaylist.tracks,
          thumbnail: localPlaylist.cover || localPlaylist.tracks[0]?.thumbnail || collection.thumbnail,
        }
      : collection;
  const t = useT(language);

  if (collectionLoading) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          padding: "88px 0",
          color: "var(--text-secondary)",
        }}
      >
        <Loader2 size={18} className="spin" />
        <span>Loading...</span>
      </div>
    );
  }

  if (!activeCollection) return null;

  const shufflePlay = () => {
    if (!activeCollection.tracks.length) return;
    const shuffled = [...activeCollection.tracks];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    void playTrack(shuffled[0], shuffled, 0, { disableShuffle: true, queueIndexHint: 0 });
  };

  return (
    <div>
      <div className="collection-hero">
        <div className="collection-meta">
          <div className={`collection-art ${activeCollection.kind === "artist" ? "artist" : ""}`}>
            <Artwork src={activeCollection.thumbnail} alt={activeCollection.title} iconSize={40} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                textTransform: "uppercase",
                letterSpacing: "0.08em",
                color: "var(--text-muted)",
                marginBottom: 6,
              }}
            >
              {activeCollection.kind}
            </div>
            <h1 style={{ fontSize: 30, fontWeight: 800, letterSpacing: "-0.03em" }}>
              {activeCollection.title}
            </h1>
            <div style={{ fontSize: 13.5, color: "var(--text-secondary)", marginTop: 4 }}>
              {activeCollection.subtitle}
            </div>
          </div>
        </div>

        {activeCollection.tracks.length > 0 && (
          <div style={{ display: "flex", gap: 8 }}>
            <button
              className="btn-primary"
              onClick={() =>
                void playTrack(activeCollection.tracks[0], activeCollection.tracks, 0, {
                  disableShuffle: true,
                  queueIndexHint: 0,
                })
              }
            >
              <Play size={14} fill="currentColor" /> {t.playAll}
            </button>
            <button className="btn-ghost" onClick={shufflePlay}>
              <Shuffle size={14} /> {t.shufflePlay}
            </button>
          </div>
        )}
      </div>

      <div className="track-table" style={{ marginBottom: 32 }}>
        {activeCollection.tracks.map((track, idx) => (
          <CollectionRow
            key={`${track.id}_${idx}`}
            track={track}
            idx={idx}
            tracks={activeCollection.tracks}
          />
        ))}
      </div>

      {activeCollection.related.length > 0 && (
        <section className="shelf-block">
          <div className="shelf-head">
            <h2 className="shelf-title">
              {language === "en" ? "More like this" : "Похожие релизы"}
            </h2>
          </div>
          <div className="square-grid">
            {activeCollection.related.slice(0, 8).map((item) => (
              <SquareShelfCard key={item.id} item={item} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
