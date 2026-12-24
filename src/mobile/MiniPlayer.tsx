import React, { useRef } from "react";
import { Loader2, Pause, Play, SkipForward } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useProgressStore } from "../store/useProgressStore";
import { Img } from "./components";
import { LiveLine } from "../components/Live";
import { useLens } from "../components/Glass";
import { pokePulse } from "../lib/pulse";
import { useT } from "../i18n/translations";
import { useSmoothProgress } from "./progress";
import { RoomChip } from "../social/RoomChip";
import { useSocial } from "../social/social";

/** Docked above the bottom nav. Tap or swipe up opens the full player; a swipe
 *  sideways changes the song. */
export const MiniPlayer: React.FC<{ onOpen: () => void }> = ({ onOpen }) => {
  const track = useAppStore((s) => s.playback.track);
  const lens = useLens<HTMLDivElement>(25, 44);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const nextTrack = useAppStore((s) => s.nextTrack);
  const isPlaying = useProgressStore((s) => s.isPlaying);
  const isBuffering = useProgressStore((s) => s.isBuffering);
  const inRoom = useSocial((s) => Boolean(s.room));
  const prevTrack = useAppStore((s) => s.prevTrack);
  const language = useAppStore((s) => s.settings.language);
  const t = useT(language);
  const played = useRef(0);
  const from = useRef<{ x: number; y: number } | null>(null);
  /** A swipe also ends in a click: that one must not open the player. */
  const swiped = useRef(false);

  useSmoothProgress((time, duration) => {
    const next = duration > 0 ? Math.min(1, time / duration) : 0;
    if (next === played.current) return;
    played.current = next;
    pokePulse();
  }, !!track);

  if (!track) {
    return inRoom ? (
      <div ref={lens} className="m-mini">
        <RoomChip />
      </div>
    ) : null;
  }

  const finish = (e: React.PointerEvent) => {
    const start = from.current;
    from.current = null;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      swiped.current = true;
      void (dx < 0 ? nextTrack() : prevTrack());
    } else if (dy < -28) {
      swiped.current = true;
      onOpen();
    }
  };

  return (
    <div
      ref={lens}
      className="m-mini"
      onPointerDown={(e) => {
        swiped.current = false;
        from.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={finish}
      onPointerCancel={() => {
        from.current = null;
      }}
      onClickCapture={(e) => {
        if (!swiped.current) return;
        swiped.current = false;
        e.stopPropagation();
      }}
    >
      <LiveLine fraction={() => played.current} rise={18} />
      <button className="m-mini-open" aria-label={`${track.title} — ${track.artist}`} onClick={onOpen}>
        <Img src={track.thumbnail} size={96} className="m-mini-art" eager />
        <span className="m-mini-text">
          <span className="m-mini-title">{track.title}</span>
          <span className="m-mini-sub">{track.artist}</span>
          <RoomChip />
        </span>
      </button>
      <button
        className="m-icon-btn"
        aria-label={isPlaying ? t.tipPause : t.tipPlay}
        onClick={() => void togglePlay()}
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
        aria-label={t.tipNext}
        onClick={() => void nextTrack()}
      >
        <SkipForward size={22} fill="currentColor" />
      </button>
    </div>
  );
};
