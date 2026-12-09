import React from "react";
import { motion } from "motion/react";
import { Play, Pause, Heart } from "lucide-react";
import type { ShelfItem, Track } from "../types/music";
import { useAppStore } from "../store/useAppStore";
import { Artwork } from "./Artwork";

interface CompactTrackCardProps {
  track: Track;
  queueContext?: Track[];
}

export const CompactTrackCard: React.FC<CompactTrackCardProps> = ({
  track,
  queueContext,
}) => {
  const { playback, library, playTrack, togglePlay, toggleFavorite, openContextMenu } =
    useAppStore();

  const isCurrent = playback.track?.id === track.id;
  const isFav = library.favorites.some((f) => f.id === track.id);

  return (
    <motion.div
      whileTap={{ scale: 0.99 }}
      className={`compact-row ${isCurrent ? "playing" : ""}`}
      onClick={() => {
        if (isCurrent) void togglePlay();
        else void playTrack(track, queueContext);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        openContextMenu(e.clientX, e.clientY, track);
      }}
    >
      <div className="thumb-sm">
        <Artwork src={track.thumbnail} alt={track.title} iconSize={16} />
        <div className="thumb-play-mask">
          {isCurrent && playback.isPlaying ? (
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
  const {
    playback,
    library,
    playTrack,
    togglePlay,
    toggleFavorite,
    openCollection,
    openContextMenu,
  } = useAppStore();

  const track = item.track || null;
  const isCurrent = track ? playback.track?.id === track.id : false;
  const isFav = track ? library.favorites.some((f) => f.id === track.id) : false;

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
      onClick={handleClick}
      onContextMenu={(e) => {
        if (!track) return;
        e.preventDefault();
        openContextMenu(e.clientX, e.clientY, track);
      }}
    >
      <div className={`square-art-wrap ${item.itemType === "artist" ? "artist" : ""}`}>
        <Artwork src={item.thumbnail} alt={item.title} iconSize={28} />
        <div className="square-fab">
          {isCurrent && playback.isPlaying ? (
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
