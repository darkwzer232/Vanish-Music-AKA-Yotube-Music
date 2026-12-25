import React from "react";
import { motion } from "motion/react";
import { Play, Pause, Heart } from "lucide-react";
import type { ShelfItem, Track } from "../types/music";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { Artwork } from "./Artwork";
import { useT } from "../i18n/translations";

interface CompactTrackCardProps {
  track: Track;
  queueContext?: Track[];
}

export const CompactTrackCard: React.FC<CompactTrackCardProps> = ({
  track,
  queueContext,
}) => {
  // Select primitives only: a card re-renders when ITS play/like state flips,
  // not on every playback/library update (dozens of cards are mounted at once).
  const { isCurrent, isPlayingThis, isFav, lang, playTrack, togglePlay, toggleFavorite, openContextMenu } =
    useAppStore(
      useShallow((s) => ({
        isCurrent: s.playback.track?.id === track.id,
        isPlayingThis: s.playback.track?.id === track.id && s.playback.isPlaying,
        isFav: s.library.favorites.some((f) => f.id === track.id),
        lang: s.settings.language,
        playTrack: s.playTrack,
        togglePlay: s.togglePlay,
        toggleFavorite: s.toggleFavorite,
        openContextMenu: s.openContextMenu,
      }))
    );

  const t = useT(lang);

  const activate = () => {
    if (isCurrent) void togglePlay();
    else void playTrack(track, queueContext);
  };

  return (
    <motion.div
      whileTap={{ scale: 0.99 }}
      className={`compact-row ${isCurrent ? "playing" : ""}`}
      role="button"
      tabIndex={0}
      aria-label={`${track.title} — ${track.artist}`}
      onClick={activate}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          activate();
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        openContextMenu(e.clientX, e.clientY, track);
      }}
    >
      <div className="thumb-sm">
        <Artwork src={track.thumbnail} alt={track.title} iconSize={16} />
        <div className="thumb-play-mask">
          {isPlayingThis ? (
            <Pause size={17} fill="currentColor" />
          ) : (
            <Play size={17} fill="currentColor" style={{ marginLeft: 2 }} />
          )}
        </div>
      </div>

      <div className="item-info">
        <div className="item-title">{track.title}</div>
        <div className="item-sub">
          {track.artist}
          {track.year ? ` · ${track.year}` : ""}
        </div>
      </div>

      <button
        className={`icon-btn row-like ${isFav ? "liked" : ""}`}
        aria-label={isFav ? t.removeFavorite : t.toggleFavorite}
        title={isFav ? t.removeFavorite : t.toggleFavorite}
        aria-pressed={isFav}
        onClick={(e) => {
          e.stopPropagation();
          void toggleFavorite(track);
        }}
      >
        <Heart size={14} fill={isFav ? "currentColor" : "none"} />
      </button>
    </motion.div>
  );
};

interface SquareShelfCardProps {
  item: ShelfItem;
  siblingTracks?: Track[];
}

export const SquareShelfCard: React.FC<SquareShelfCardProps> = ({
  item,
  siblingTracks,
}) => {
  const track = item.track || null;
  const trackId = track?.id ?? null;
  const {
    isCurrent,
    isPlayingThis,
    isFav,
    playTrack,
    togglePlay,
    toggleFavorite,
    openCollection,
    openContextMenu,
  } = useAppStore(
    useShallow((s) => ({
      isCurrent: trackId !== null && s.playback.track?.id === trackId,
      isPlayingThis: trackId !== null && s.playback.track?.id === trackId && s.playback.isPlaying,
      isFav: trackId !== null && s.library.favorites.some((f) => f.id === trackId),
      playTrack: s.playTrack,
      togglePlay: s.togglePlay,
      toggleFavorite: s.toggleFavorite,
      openCollection: s.openCollection,
      openContextMenu: s.openContextMenu,
    }))
  );

  const handleClick = () => {
    if (track) {
      if (isCurrent) void togglePlay();
      else void playTrack(track, siblingTracks);
    } else if (item.browseId) {
      void openCollection(item.browseId, item.itemType);
    }
  };

  return (
    <motion.div
      whileHover={{ y: -3 }}
      transition={{ type: "spring", stiffness: 360, damping: 28 }}
      className="square-card"
      role="button"
      tabIndex={0}
      aria-label={item.subtitle ? `${item.title} — ${item.subtitle}` : item.title}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          handleClick();
        }
      }}
      onContextMenu={(e) => {
        if (!track) return;
        e.preventDefault();
        openContextMenu(e.clientX, e.clientY, track);
      }}
    >
      <div className={`square-art-wrap ${item.itemType === "artist" ? "artist" : ""}`}>
        <Artwork src={item.thumbnail} alt={item.title} iconSize={28} />
        <div className="square-fab">
          {isPlayingThis ? (
            <Pause size={16} fill="currentColor" />
          ) : (
            <Play size={16} fill="currentColor" style={{ marginLeft: 2 }} />
          )}
        </div>
      </div>

      <div className="square-caption">
        <div className="item-info">
          <div className="item-title">{item.title}</div>
          <div className="item-sub">{item.subtitle}</div>
        </div>
        {track && (
          <button
            className={`icon-btn ${isFav ? "liked" : ""}`}
            style={{ width: 26, height: 26 }}
            onClick={(e) => {
              e.stopPropagation();
              void toggleFavorite(track);
            }}
          >
            <Heart size={13} fill={isFav ? "currentColor" : "none"} />
          </button>
        )}
      </div>
    </motion.div>
  );
};
