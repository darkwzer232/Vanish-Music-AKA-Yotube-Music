import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Loader2, MoreVertical, Music2 } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import type { ShelfItem, Track } from "../types/music";
import { formatTime } from "../lib/format";
import { LiveBars } from "../components/Live";

/** Ask Google's image CDN for a size that fits the slot (YT Music thumbs are often 60-120 px). */
export function sizedThumb(url: string | null | undefined, px: number): string {
  if (!url) return "";
  if (/=w\d+-h\d+/.test(url)) return url.replace(/=w\d+-h\d+/, `=w${px}-h${px}`);
  if (/=s\d+/.test(url)) return url.replace(/=s\d+/, `=s${px}`);
  return url;
}

/** Lazy, async-decoded image with a quiet placeholder; no JS load state. */
export const Img: React.FC<{
  src?: string | null;
  size?: number;
  round?: boolean;
  className?: string;
  eager?: boolean;
}> = ({ src, size = 120, round, className = "", eager }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <div className={`m-img ${round ? "round" : ""} ${className}`}>
      {src && !failed ? (
        <img
          src={sizedThumb(src, size)}
          alt=""
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setFailed(true)}
        />
      ) : (
        <Music2 size={Math.max(16, Math.round(size / 5))} strokeWidth={1.6} />
      )}
    </div>
  );
};

export const Spinner: React.FC<{ label?: string }> = ({ label }) => (
  <div className="m-center">
    <Loader2 size={22} className="spin" />
    {label && <span>{label}</span>}
  </div>
);

export const Empty: React.FC<{ icon?: React.ReactNode; text: string; action?: React.ReactNode }> = ({
  icon,
  text,
  action,
}) => (
  <div className="m-empty">
    {icon}
    <div>{text}</div>
    {action}
  </div>
);

/** Large page title (root tabs). Scrolls away with the content. */
export const PageHeader: React.FC<{ title: string; actions?: React.ReactNode }> = ({ title, actions }) => (
  <header className="m-page-header">
    <h1>{title}</h1>
    {actions && <div className="m-page-actions">{actions}</div>}
  </header>
);

/** Sticky bar with a back arrow (sub-pages). Back = the same as the hardware Back button. */
export const SubBar: React.FC<{ title?: string; actions?: React.ReactNode }> = ({ title, actions }) => (
  <header className="m-subbar">
    <button className="m-icon-btn" aria-label="Back" onClick={() => history.back()}>
      <ArrowLeft size={22} />
    </button>
    <div className="m-subbar-title">{title}</div>
    {actions}
  </header>
);

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="m-chips" role="tablist">
      {options.map((o) => (
        <button
          key={o.id}
          role="tab"
          aria-selected={value === o.id}
          className={`m-chip ${value === o.id ? "active" : ""}`}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Renders a long list in pages: the first `step` items, then more each time a sentinel near
 * the end scrolls into view. Returns how many to render and the sentinel element.
 */
export function useIncremental(total: number, step = 50): [number, React.ReactNode] {
  const [count, setCount] = useState(step);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || count >= total) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setCount((c) => c + step);
      },
      { rootMargin: "600px 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [count, total, step]);
  const sentinel = count < total ? <div ref={ref} className="m-sentinel" /> : null;
  return [Math.min(count, total), sentinel];
}

interface TrackRowProps {
  track: Track;
  /** The list it belongs to: playing a row plays this list as the queue. */
  list?: Track[];
  index?: number;
  /** Replace the default "artist · duration" line. */
  subtitle?: string;
  number?: number;
  onPlay?: () => void;
}

/** One song: tap plays (or pauses if it's the current one), long-press / ⋮ opens actions. */
export const TrackRow: React.FC<TrackRowProps> = memo(({ track, list, index, subtitle, number, onPlay }) => {
  const isCurrent = useAppStore((s) => s.playback.track?.id === track.id);
  const playTrack = useAppStore((s) => s.playTrack);
  const togglePlay = useAppStore((s) => s.togglePlay);
  const openMenu = useAppStore((s) => s.openContextMenu);

  const activate = () => {
    if (onPlay) return onPlay();
    if (isCurrent) void togglePlay();
    else
      void playTrack(
        track,
        list,
        0,
        typeof index === "number" ? { queueIndexHint: index } : undefined
      );
  };

  return (
    <div
      className={`m-row ${isCurrent ? "current" : ""}`}
      role="button"
      tabIndex={0}
      onClick={activate}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(0, 0, track);
      }}
    >
      {typeof number === "number" ? (
        <div className="m-row-num">{isCurrent ? <LiveBars /> : number}</div>
      ) : (
        <Img src={track.thumbnail} size={96} className="m-row-art" />
      )}
      <div className="m-row-text">
        <div className="m-row-title">
          {track.explicit && <span className="m-explicit">E</span>}
          {track.title}
        </div>
        <div className="m-row-sub">
          {subtitle ?? [track.artist, track.durationSec ? formatTime(track.durationSec) : ""].filter(Boolean).join(" · ")}
        </div>
      </div>
      {isCurrent && typeof number !== "number" && <LiveBars />}
      <button
        className="m-icon-btn m-row-more"
        aria-label="More"
        onClick={(e) => {
          e.stopPropagation();
          openMenu(0, 0, track);
        }}
      >
        <MoreVertical size={20} />
      </button>
    </div>
  );
});
TrackRow.displayName = "TrackRow";

/** Card in a horizontal shelf: album / playlist / artist / single song. */
export const ShelfCard: React.FC<{ item: ShelfItem; siblings?: Track[] }> = memo(
  ({ item, siblings }) => {
    const trackId = item.track?.id ?? null;
    const isCurrent = useAppStore((s) => trackId !== null && s.playback.track?.id === trackId);
    const playTrack = useAppStore((s) => s.playTrack);
    const togglePlay = useAppStore((s) => s.togglePlay);
    const openCollection = useAppStore((s) => s.openCollection);
    const openMenu = useAppStore((s) => s.openContextMenu);
    const round = item.itemType === "artist";

    const activate = () => {
      if (item.track) {
        if (isCurrent) void togglePlay();
        else void playTrack(item.track, siblings);
      } else if (item.browseId) {
        void openCollection(item.browseId, item.itemType);
      }
    };

    return (
      <div
        className={`m-card ${round ? "round" : ""} ${isCurrent ? "current" : ""}`}
        role="button"
        tabIndex={0}
        onClick={activate}
        onContextMenu={(e) => {
          if (!item.track) return;
          e.preventDefault();
          openMenu(0, 0, item.track);
        }}
      >
        <Img src={item.thumbnail} size={288} round={round} className="m-card-art" />
        <div className="m-card-title">{item.title}</div>
        {item.subtitle && <div className="m-card-sub">{item.subtitle}</div>}
      </div>
    );
  }
);
ShelfCard.displayName = "ShelfCard";

/** A titled horizontal row of cards. */
export const CardShelf: React.FC<{ title: string; items: ShelfItem[] }> = ({ title, items }) => {
  const siblings = useMemo(() => items.map((i) => i.track).filter((t): t is Track => !!t), [items]);
  if (!items.length) return null;
  return (
    <section className="m-shelf">
      <h2 className="m-shelf-title">{title}</h2>
      <div className="m-hscroll">
        {items.map((it) => (
          <ShelfCard key={`${it.itemType}_${it.id}`} item={it} siblings={siblings} />
        ))}
      </div>
    </section>
  );
};
