import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { RefreshCw, Loader2, ChevronLeft, ChevronRight, Pause, Play, Radio } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useProgressStore } from "../../store/useProgressStore";
import { Artwork } from "../Artwork";
import { LiveMeter } from "../Live";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../../i18n/translations";
import { CompactTrackCard, SquareShelfCard } from "../TrackCard";
import type { Track } from "../../types/music";

/** Touch devices: shelves appear at once (a staggered entrance per shelf stutters on phones). */
const COARSE_POINTER =
  typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;

function getGreeting(lang: string): string {
  const h = new Date().getHours();
  if (lang === "en") {
    if (h < 6) return "Late Night";
    if (h < 12) return "Good Morning";
    if (h < 18) return "Good Afternoon";
    return "Good Evening";
  }
  if (h < 6) return "Доброй ночи";
  if (h < 12) return "Доброе утро";
  if (h < 18) return "Добрый день";
  return "Добрый вечер";
}

/**
 * Horizontal shelf with snap scrolling + prev/next buttons.
 * Replaces the wrapping grid that left a lone card on a second row.
 */
const ShelfCarousel: React.FC<{ title: string; subtitle?: string | null; children: React.ReactNode }> = ({
  title,
  subtitle,
  children,
}) => {
  const t = useT(useAppStore((s) => s.settings.language));
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [edges, setEdges] = useState({ start: true, end: true });

  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const start = el.scrollLeft <= 2;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
    setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [measure]);

  const page = (dir: 1 | -1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.9, behavior: "smooth" });
  };

  return (
    <>
      <div className="shelf-head">
        <div>
          <h2 className="shelf-title">{title}</h2>
          {subtitle && <div className="shelf-sub">{subtitle}</div>}
        </div>
        {!(edges.start && edges.end) && (
          <div className="shelf-nav">
            <button
              className="icon-btn"
              onClick={() => page(-1)}
              disabled={edges.start}
              aria-label={t.tipScrollLeft}
              title={t.tipScrollLeft}
            >
              <ChevronLeft size={17} />
            </button>
            <button
              className="icon-btn"
              onClick={() => page(1)}
              disabled={edges.end}
              aria-label={t.tipScrollRight}
              title={t.tipScrollRight}
            >
              <ChevronRight size={17} />
            </button>
          </div>
        )}
      </div>
      <div
        ref={scrollerRef}
        className={`square-grid shelf-carousel ${edges.end ? "" : "fade-end"} ${edges.start ? "" : "fade-start"}`}
      >
        {children}
      </div>
    </>
  );
};

/** The song that plays, first on the screen, with its sound. */
const HomeStage: React.FC = () => {
  const { track, language, setTab, togglePlay, startRadio } = useAppStore(
    useShallow((s) => ({
      track: s.playback.track,
      language: s.settings.language,
      setTab: s.setTab,
      togglePlay: s.togglePlay,
      startRadio: s.startRadioFromTrack,
    }))
  );
  const playing = useProgressStore((s) => s.isPlaying);
  const t = useT(language);
  if (!track) return null;
  return (
    <section className="home-stage" aria-label={t.navNowPlaying}>
      <button className="home-stage-cover" onClick={() => setTab("now-playing")} aria-label={t.navNowPlaying}>
        <Artwork src={track.thumbnail} alt={track.title} iconSize={40} />
      </button>
      <div className="home-stage-main">
        <LiveMeter className="home-stage-meter" gap={5} bar={6} />
        <h2 className="home-stage-title" title={track.title}>
          {track.title}
        </h2>
        <div className="home-stage-row">
          <div className="home-stage-artist">{track.artist}</div>
          <div className="home-stage-actions">
            <button className="btn-primary" onClick={() => void togglePlay()}>
              {playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
              {playing ? t.tipPause : t.tipPlay}
            </button>
            <button className="btn-ghost" onClick={() => void startRadio(track)}>
              <Radio size={15} />
              {t.startRadio}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};

export const HomeView: React.FC = () => {
  const { homeShelves, homeLoading, homeError, activeMood, settings, loadHome } = useAppStore(
    useShallow((s) => ({
      homeShelves: s.homeShelves,
      homeLoading: s.homeLoading,
      homeError: s.homeError,
      activeMood: s.activeMood,
      settings: s.settings,
      loadHome: s.loadHome,
    }))
  );
  const t = useT(settings.language);
  const isEn = settings.language === "en";

  const moods = [
    { id: "all", label: isEn ? "For You" : "Для вас" },
    { id: "focus", label: isEn ? "Focus" : "Фокус" },
    { id: "energy", label: isEn ? "Energy" : "Энергия" },
    { id: "chill", label: isEn ? "Chill" : "Релакс" },
    { id: "commute", label: isEn ? "Night Drive" : "В дорогу" },
  ];

  return (
    <div>
      {/* Clean Editorial Header + Mood Filter Pills (no AI marketing hero banner) */}
      <div className="home-top">
        <h1 className="greeting-title">{getGreeting(settings.language)}</h1>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div className="mood-bar">
            {moods.map((m) => {
              const active = activeMood === m.id;
              return (
                <button
                  key={m.id}
                  className={`mood-chip ${active ? "active" : ""}`}
                  onClick={() => void loadHome(m.id)}
                >
                  {active && (
                    <motion.span
                      layoutId="mood-active-pill"
                      className="mood-chip-bg"
                      transition={{ type: "spring", stiffness: 460, damping: 35 }}
                    />
                  )}
                  {m.label}
                </button>
              );
            })}
          </div>

          <button
            className="icon-btn"
            onClick={() => void loadHome(activeMood)}
            disabled={homeLoading}
            title={t.refreshFeed}
          >
            <RefreshCw size={15} className={homeLoading ? "spin" : ""} />
          </button>
        </div>
      </div>

      <HomeStage />

      {homeLoading && homeShelves.length === 0 && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            padding: "88px 0",
            color: "var(--text-secondary)",
            fontSize: 13.5,
          }}
        >
          <Loader2 size={18} className="spin" />
          <span>{isEn ? "Loading YouTube Music..." : "Загружаю рекомендации YouTube Music..."}</span>
        </div>
      )}

      {homeError && homeShelves.length === 0 && (
        <div style={{ padding: "48px 0", display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start" }}>
          <div style={{ fontWeight: 700, fontSize: 16 }}>
            {isEn ? "Could not load YouTube Music feed" : "Не удалось загрузить ленту YouTube Music"}
          </div>
          <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>{homeError}</div>
          <button className="btn-primary" onClick={() => void loadHome(activeMood)}>
            {t.refreshFeed}
          </button>
        </div>
      )}

      {homeShelves.map((shelf, sIdx) => {
        const shelfTracks = shelf.items
          .map((i) => i.track)
          .filter((tr): tr is Track => Boolean(tr));

        return (
          <motion.section
            key={shelf.id}
            className="shelf-block"
            initial={COARSE_POINTER ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, delay: Math.min(sIdx * 0.06, 0.24), ease: [0.22, 1, 0.36, 1] }}
          >
            {shelf.layout === "compact-grid" && shelfTracks.length > 0 ? (
              <>
              <div className="shelf-head">
                <div>
                  <h2 className="shelf-title">{shelf.title}</h2>
                  {shelf.subtitle && <div className="shelf-sub">{shelf.subtitle}</div>}
                </div>
              </div>
              <div className="compact-grid">
                {shelfTracks.slice(0, 8).map((track) => (
                  <CompactTrackCard
                    key={track.id}
                    track={track}
                    queueContext={shelfTracks}
                  />
                ))}
              </div>
              </>
            ) : (
              <ShelfCarousel title={shelf.title} subtitle={shelf.subtitle}>
                {shelf.items.slice(0, 20).map((item) => (
                  <SquareShelfCard
                    key={item.id}
                    item={item}
                    siblingTracks={shelfTracks}
                  />
                ))}
              </ShelfCarousel>
            )}
          </motion.section>
        );
      })}
    </div>
  );
};
