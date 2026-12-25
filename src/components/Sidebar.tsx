import React from "react";
import { motion } from "motion/react";
import {
  Home,
  Disc3,
  AlignLeft,
  Heart,
  Settings,
  Plus,
  RefreshCw,
  ShieldCheck,
  ArrowDownToLine,
  Users,
} from "lucide-react";
import { useSocial } from "../social/social";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../i18n/translations";
import { Artwork } from "./Artwork";
import type { NavTab } from "../types/music";

export const Sidebar: React.FC = () => {
  const {
    activeTab,
    setTab,
    settings,
    library,
    playback,
    openLocalPlaylist,
    syncYtmPlaylists,
  } = useAppStore(
    useShallow((s) => ({
      activeTab: s.activeTab,
      setTab: s.setTab,
      settings: s.settings,
      library: s.library,
      playback: s.playback,
      openLocalPlaylist: s.openLocalPlaylist,
      syncYtmPlaylists: s.syncYtmPlaylists,
    }))
  );
  const t = useT(settings.language);
  const unreadTotal = useSocial((s) => Object.values(s.unread).reduce((a, b) => a + b, 0));

  const navItems: { id: NavTab; label: string; icon: React.ReactNode }[] = [
    { id: "home", label: t.navHome, icon: <Home size={17} strokeWidth={1.9} /> },
    { id: "now-playing", label: t.navNowPlaying, icon: <Disc3 size={17} strokeWidth={1.9} /> },
    { id: "lyrics", label: t.navLyrics, icon: <AlignLeft size={17} strokeWidth={1.9} /> },
    { id: "library", label: t.navLibrary, icon: <Heart size={17} strokeWidth={1.9} /> },
    { id: "friends", label: t.navFriends, icon: <Users size={17} strokeWidth={1.9} /> },
    { id: "import", label: t.navImport, icon: <ArrowDownToLine size={17} strokeWidth={1.9} /> },
    { id: "settings", label: t.navSettings, icon: <Settings size={17} strokeWidth={1.9} /> },
  ];

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <img src="./logo.svg" alt="" className="sidebar-logo" />
        <span className="sidebar-brand-name">Vanish Sound</span>
      </div>

      <nav className="nav-section">
        {navItems.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              className={`nav-item ${isActive ? "active" : ""}`}
              onClick={() => setTab(item.id)}
            >
              {isActive && (
                <motion.div
                  layoutId="sidebar-active-pill"
                  className="nav-active-pill"
                  transition={{ type: "spring", stiffness: 460, damping: 36 }}
                >
                </motion.div>
              )}
              <span style={{ color: isActive ? "var(--accent)" : "inherit", display: "flex" }}>
                {item.icon}
              </span>
              <span>{item.label}</span>
              {item.id === "friends" && unreadTotal > 0 && <span className="nav-badge">{unreadTotal}</span>}
            </button>
          );
        })}
      </nav>

      <div className="sidebar-sep" />

      <div className="sidebar-subhead">
        <span>{t.playlistsTab}</span>
        <div style={{ display: "flex", gap: 2 }}>
          {playback.loggedIn && (
            <button
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              onClick={() => void syncYtmPlaylists()}
              title={t.syncPlaylists}
            >
              <RefreshCw size={12} />
            </button>
          )}
          <button
            className="icon-btn"
            style={{ width: 24, height: 24 }}
            onClick={() => setTab("library")}
            title={t.createPlaylist}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      <div className="sidebar-playlists">
        {library.playlists.length === 0 ? (
          <div style={{ padding: "8px 10px", fontSize: 12, color: "var(--text-muted)" }}>
            {settings.language === "en" ? "No playlists yet" : "Плейлистов пока нет"}
          </div>
        ) : (
          library.playlists.map((pl) => (
            <button
              key={pl.id}
              className="sidebar-pl-btn"
              onClick={() => openLocalPlaylist(pl.id)}
            >
              <div className="sidebar-pl-cover">
                <Artwork src={pl.cover} iconSize={14} />
              </div>
              <div className="sidebar-pl-info">
                <span className="sidebar-pl-title">{pl.name}</span>
                <span className="sidebar-pl-meta">
                  {pl.isYtmSynced ? t.ytmSyncedBadge : `${pl.tracks.length} ${t.tracksCount}`}
                </span>
              </div>
            </button>
          ))
        )}
      </div>

      <div className="sidebar-footnote">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
          <ShieldCheck size={12} style={{ color: "var(--accent)" }} />
          AdBlock
        </span>
        <span style={{ fontVariantNumeric: "tabular-nums" }}>
          {playback.adBlockedCount > 0 ? `${playback.adBlockedCount}` : "Active"}
        </span>
      </div>
    </aside>
  );
};
