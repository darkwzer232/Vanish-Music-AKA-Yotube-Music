import React, { useRef } from "react";
import { Loader2, Pause, Play, SkipForward } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useProgressStore } from "../store/useProgressStore";
import { Img } from "./components";
import { useSmoothProgress } from "./progress";
import { RoomChip } from "../social/RoomChip";
import { useSocial } from "../social/social";

/** Docked above the bottom nav. Tap or swipe up opens the full player. */
export const MiniPlayer: React.FC<{ onOpen: () => void }> = ({ onOpen }) => {
  const track = useAppStore((s) => s.playback.track);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const nextTrack = useAppStore((s) => s.nextTrack);
  const isPlaying = useProgressStore((s) => s.isPlaying);
  const isBuffering = useProgressStore((s) => s.isBuffering);
  const inRoom = useSocial((s) => Boolean(s.room));
  const barRef = useRef<HTMLDivElement | null>(null);
  const startY = useRef<number | null>(null);

  useSmoothProgress((time, duration) => {
    const el = barRef.current;
    if (el) el.style.transform = `scaleX(${duration > 0 ? Math.min(1, time / duration) : 0})`;
  }, !!track);

  if (!track) {
    return inRoom ? (
      <div className="m-mini">
        <RoomChip />
      </div>
    ) : null;
  }

  return (
    <div
      className="m-mini"
      role="button"
      tabIndex={0}
      aria-label={`${track.title} — ${track.artist}`}
      onClick={onOpen}
      onPointerDown={(e) => {
        startY.current = e.clientY;
      }}
      onPointerUp={(e) => {
        if (startY.current !== null && startY.current - e.clientY > 28) onOpen();
        startY.current = null;
      }}
      onPointerCancel={() => {
        startY.current = null;
      }}
    >
      <Img src={track.thumbnail} size={96} className="m-mini-art" eager />
      <div className="m-mini-text">
        <div className="m-mini-title">{track.title}</div>
        <div className="m-mini-sub">{track.artist}</div>
        <RoomChip />
      </div>
      <button
        className="m-icon-btn"
        aria-label={isPlaying ? "Pause" : "Play"}
        onClick={(e) => {
          e.stopPropagation();
          void togglePlay();
        }}
      >
        {isBuffering ? (
          <Loader2 size={22} className="spin" />
        ) : isPlaying ? (
          <Pause size={24} fill="currentColor" />
        ) : (
          <Play size={24} fill="currentColor" />
        )}
      </button>
      <button
        className="m-icon-btn"
        aria-label="Next"
        onClick={(e) => {
          e.stopPropagation();
          void nextTrack();
        }}
      >
        <SkipForward size={22} fill="currentColor" />
      </button>
      <div className="m-mini-progress">
        <div ref={barRef} className="m-mini-progress-fill" />
      </div>
    </div>
  );
};
