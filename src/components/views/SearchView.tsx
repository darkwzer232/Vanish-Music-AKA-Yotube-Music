import React, { useState } from "react";
import { Loader2, Search, Clock } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../../i18n/translations";
import { CompactTrackCard, SquareShelfCard } from "../TrackCard";

type FilterTab = "all" | "songs" | "artists" | "albums" | "playlists";

export const SearchView: React.FC = () => {
  const { searchResult, searchLoading, searchQuery, library, settings, runSearch } = useAppStore(
    useShallow((s) => ({
      searchResult: s.searchResult,
      searchLoading: s.searchLoading,
      searchQuery: s.searchQuery,
      library: s.library,
      settings: s.settings,
      runSearch: s.runSearch,
    }))
  );
  const t = useT(settings.language);
  const [filter, setFilter] = useState<FilterTab>("all");

  return (
    <div>
      <div className="home-top">
        <h1 className="greeting-title" style={{ fontSize: 22 }}>
          {searchQuery ? `«${searchQuery}»` : t.searchBtn}
        </h1>
        <div className="seg-tabs">
          {(
            [
              ["all", t.allTab],
              ["songs", t.songsTab],
              ["artists", t.artistsTab],
              ["albums", t.albumsTab],
              ["playlists", t.playlistsTab],
            ] as [FilterTab, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              className={`seg-tab ${filter === id ? "active" : ""}`}
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {library.searchHistory.length > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 22, flexWrap: "wrap" }}>
          <span
            style={{
              fontSize: 12,
              color: "var(--text-muted)",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              marginRight: 4,
            }}
          >
            <Clock size={12} /> {t.recentSearches}
          </span>
          {library.searchHistory.slice(0, 7).map((q) => (
            <button
              key={q}
              className="chrome-pill"
              style={{ height: 26, fontSize: 11.5 }}
              onClick={() => void runSearch(q)}
            >
              {q}
            </button>
          ))}
        </div>
      )}

      {searchLoading && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            padding: "70px 0",
            color: "var(--text-secondary)",
          }}
        >
          <Loader2 size={18} className="spin" />
          <span>{settings.language === "en" ? "Searching..." : "Ищу в YouTube Music..."}</span>
        </div>
      )}

      {!searchLoading && !searchResult && (
        <div style={{ padding: "80px 0", textAlign: "center", color: "var(--text-muted)" }}>
          <Search size={32} style={{ marginBottom: 12, opacity: 0.4 }} />
          <div>{t.searchPlaceholder}</div>
        </div>
      )}

      {!searchLoading && searchResult && (
        <>
          {(filter === "all" || filter === "songs") && searchResult.tracks.length > 0 && (
            <section className="shelf-block">
              <div className="shelf-head">
                <h2 className="shelf-title">{t.songsTab}</h2>
              </div>
              <div className="compact-grid">
                {searchResult.tracks.map((track) => (
                  <CompactTrackCard
                    key={track.id}
                    track={track}
                    queueContext={searchResult.tracks}
                  />
                ))}
              </div>
            </section>
          )}

          {(filter === "all" || filter === "artists") && searchResult.artists.length > 0 && (
            <section className="shelf-block">
              <div className="shelf-head">
                <h2 className="shelf-title">{t.artistsTab}</h2>
              </div>
              <div className="square-grid">
                {searchResult.artists.map((item) => (
                  <SquareShelfCard key={item.id} item={item} />
                ))}
              </div>
            </section>
          )}

          {(filter === "all" || filter === "albums") && searchResult.albums.length > 0 && (
            <section className="shelf-block">
              <div className="shelf-head">
                <h2 className="shelf-title">{t.albumsTab}</h2>
              </div>
              <div className="square-grid">
                {searchResult.albums.map((item) => (
                  <SquareShelfCard key={item.id} item={item} />
                ))}
              </div>
            </section>
          )}

          {(filter === "all" || filter === "playlists") && searchResult.playlists.length > 0 && (
            <section className="shelf-block">
              <div className="shelf-head">
                <h2 className="shelf-title">{t.playlistsTab}</h2>
              </div>
              <div className="square-grid">
                {searchResult.playlists.map((item) => (
                  <SquareShelfCard key={item.id} item={item} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};
