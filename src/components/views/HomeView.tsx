import React from "react";
import { motion } from "motion/react";
import { RefreshCw, Loader2 } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useT } from "../../i18n/translations";
import { CompactTrackCard, SquareShelfCard } from "../TrackCard";
import type { Track } from "../../types/music";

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

export const HomeView: React.FC = () => {
  const { homeShelves, homeLoading, homeError, activeMood, settings, loadHome } = useAppStore();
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
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, delay: Math.min(sIdx * 0.06, 0.24), ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="shelf-head">
              <div>
                <h2 className="shelf-title">{shelf.title}</h2>
                {shelf.subtitle && <div className="shelf-sub">{shelf.subtitle}</div>}
              </div>
            </div>

            {shelf.layout === "compact-grid" && shelfTracks.length > 0 ? (
              <div className="compact-grid">
                {shelfTracks.slice(0, 8).map((track) => (
                  <CompactTrackCard
                    key={track.id}
                    track={track}
                    queueContext={shelfTracks}
                  />
                ))}
              </div>
            ) : (
              <div className="square-grid">
                {shelf.items.slice(0, 12).map((item) => (
                  <SquareShelfCard
                    key={item.id}
                    item={item}
                    siblingTracks={shelfTracks}
                  />
                ))}
              </div>
            )}
          </motion.section>
        );
      })}
    </div>
  );
};
