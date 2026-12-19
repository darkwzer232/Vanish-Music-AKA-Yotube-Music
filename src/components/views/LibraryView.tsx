import React, { useState } from "react";
import { Heart, ListMusic, History, Plus, Trash2, RefreshCw, Play } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../../i18n/translations";
import { CompactTrackCard } from "../TrackCard";
import { Artwork } from "../Artwork";
import { formatRelativeTime } from "../../lib/format";
import { isMobile } from "../../lib/platform";

type LibSubTab = "favorites" | "playlists" | "history";

export const LibraryView: React.FC = () => {
  const {
    library,
    playback,
    settings,
    playTrack,
    createPlaylist,
    deletePlaylist,
    openLocalPlaylist,
    clearHistory,
    syncYtmPlaylists,
    setAuthModalOpen,
    setTab,
  } = useAppStore(
    useShallow((s) => ({
      library: s.library,
      playback: s.playback,
      settings: s.settings,
      playTrack: s.playTrack,
      createPlaylist: s.createPlaylist,
      deletePlaylist: s.deletePlaylist,
      openLocalPlaylist: s.openLocalPlaylist,
      clearHistory: s.clearHistory,
      syncYtmPlaylists: s.syncYtmPlaylists,
      setAuthModalOpen: s.setAuthModalOpen,
      setTab: s.setTab,
    }))
  );
  const t = useT(settings.language);
  const [subTab, setSubTab] = useState<LibSubTab>("favorites");
  const [creating, setCreating] = useState(false);
  const [plName, setPlName] = useState("");
  const [plDesc, setPlDesc] = useState("");

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!plName.trim()) return;
    // Keep the form (and what was typed) when saving failed; the store shows the error.
    if (!(await createPlaylist(plName, plDesc))) return;
    setPlName("");
    setPlDesc("");
    setCreating(false);
  };

  return (
    <div>
      <div className="home-top">
        <div className="seg-tabs">
          <button
            className={`seg-tab ${subTab === "favorites" ? "active" : ""}`}
            onClick={() => setSubTab("favorites")}
          >
            <Heart size={13} style={{ marginRight: 6, verticalAlign: "-2px" }} />
            {t.favoritesTab} ({library.favorites.length})
          </button>
          <button
            className={`seg-tab ${subTab === "playlists" ? "active" : ""}`}
            onClick={() => setSubTab("playlists")}
          >
            <ListMusic size={13} style={{ marginRight: 6, verticalAlign: "-2px" }} />
            {t.playlistsTab} ({library.playlists.length})
          </button>
          <button
            className={`seg-tab ${subTab === "history" ? "active" : ""}`}
            onClick={() => setSubTab("history")}
          >
            <History size={13} style={{ marginRight: 6, verticalAlign: "-2px" }} />
            {t.historyTab} ({library.history.length})
          </button>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          {subTab === "favorites" && library.favorites.length > 0 && (
            <button
              className="btn-primary"
              onClick={() =>
                void playTrack(library.favorites[0], library.favorites, 0, {
                  disableShuffle: true,
                  queueIndexHint: 0,
                })
              }
            >
              <Play size={14} fill="currentColor" /> {t.playAll}
            </button>
          )}
          {subTab === "playlists" && (
            <>
              <button
                className="btn-ghost"
                onClick={() =>
                  playback.loggedIn
                    ? void syncYtmPlaylists()
                    : isMobile
                      ? setTab("settings") // no sign-in window on phones
                      : setAuthModalOpen(true)
                }
              >
                <RefreshCw size={14} />
                {playback.loggedIn ? t.syncPlaylists : t.signInGoogle}
              </button>
              <button className="btn-primary" onClick={() => setCreating((v) => !v)}>
                <Plus size={14} /> {t.createPlaylist}
              </button>
            </>
          )}
          {subTab === "history" && library.history.length > 0 && (
            <button className="btn-ghost" onClick={() => void clearHistory()}>
              <Trash2 size={14} /> {t.clearHistory}
            </button>
          )}
        </div>
      </div>

      {creating && subTab === "playlists" && (
        <form
          onSubmit={handleCreate}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 10,
            maxWidth: 460,
            padding: 18,
            borderRadius: 14,
            background: "var(--bg-elevated)",
            marginBottom: 24,
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 14 }}>{t.createPlaylist}</div>
          <input
            className="field-input"
            placeholder={t.playlistNamePlaceholder}
            value={plName}
            onChange={(e) => setPlName(e.target.value)}
            autoFocus
          />
          <input
            className="field-input"
            placeholder={t.playlistDescPlaceholder}
            value={plDesc}
            onChange={(e) => setPlDesc(e.target.value)}
          />
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" className="btn-primary">
              {t.createBtn}
            </button>
            <button type="button" className="btn-ghost" onClick={() => setCreating(false)}>
              {t.cancelBtn}
            </button>
          </div>
        </form>
      )}

      {subTab === "favorites" && (
        <>
          {library.favorites.length === 0 ? (
            <div style={{ padding: "64px 0", textAlign: "center", color: "var(--text-muted)" }}>
              {settings.language === "en"
                ? "Click the heart on any track to save it here."
                : "Нажимайте на сердечко у треков, чтобы сохранять их в избранное."}
            </div>
          ) : (
            <div className="compact-grid">
              {library.favorites.map((track) => (
                <CompactTrackCard
                  key={track.id}
                  track={track}
                  queueContext={library.favorites}
                />
              ))}
            </div>
          )}
        </>
      )}

      {subTab === "playlists" && (
        <div className="square-grid">
          {library.playlists.map((pl) => (
            <div
              key={pl.id}
              className="square-card"
              onClick={() => openLocalPlaylist(pl.id)}
            >
              <div className="square-art-wrap">
                <Artwork src={pl.cover} alt={pl.name} iconSize={34} />
              </div>
              <div className="square-caption">
                <div className="item-info">
                  <div className="item-title">{pl.name}</div>
                  <div className="item-sub">
                    {pl.isYtmSynced ? t.ytmSyncedBadge : t.localBadge} · {pl.tracks.length}{" "}
                    {t.tracksCount}
                  </div>
                </div>
                {!pl.isYtmSynced && (
                  <button
                    className="icon-btn"
                    style={{ width: 26, height: 26 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      void deletePlaylist(pl.id);
                    }}
                    title={t.deletePlaylist}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {subTab === "history" && (
        <div className="track-table">
          {library.history.length === 0 ? (
            <div style={{ padding: "64px 0", textAlign: "center", color: "var(--text-muted)" }}>
              {settings.language === "en"
                ? "Your last 100 played tracks will appear here."
                : "Здесь появится история последних 100 прослушанных треков."}
            </div>
          ) : (
            library.history.map((entry, idx) => (
              <div
                key={entry.track.id /* history is de-duplicated by track id */}
                className="compact-row"
                onClick={() =>
                  void playTrack(
                    entry.track,
                    library.history.map((h) => h.track),
                    0,
                    { queueIndexHint: idx }
                  )
                }
              >
                <div className="thumb-sm">
                  <Artwork src={entry.track.thumbnail} iconSize={16} />
                </div>
                <div className="item-info">
                  <div className="item-title">{entry.track.title}</div>
                  <div className="item-sub">{entry.track.artist}</div>
                </div>
                <span style={{ fontSize: 11.5, color: "var(--text-muted)", marginRight: 8 }}>
                  {formatRelativeTime(entry.playedAt, settings.language)}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
