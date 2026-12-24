import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Search,
  ChevronLeft,
  Minus,
  Square,
  X,
  LogIn,
  LogOut,
  RefreshCw,
  UserCheck,
  Download,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../i18n/translations";
import { api } from "../lib/bridge";
import { isMobile } from "../lib/platform";
import { useDismiss } from "../lib/useDismiss";
import { useLens } from "./Glass";

export const TitleBar: React.FC = () => {
  const {
    settings,
    playback,
    searchQuery,
    tabHistory,
    updateInfo,
    runSearch,
    toggleIsland,
    openGoogleLogin,
    setAuthModalOpen,
    logoutGoogle,
    syncYtmPlaylists,
    goBack,
    setTab,
  } = useAppStore(
    useShallow((s) => ({
      settings: s.settings,
      playback: s.playback,
      searchQuery: s.searchQuery,
      tabHistory: s.tabHistory,
      updateInfo: s.updateInfo,
      runSearch: s.runSearch,
      toggleIsland: s.toggleIsland,
      openGoogleLogin: s.openGoogleLogin,
      setAuthModalOpen: s.setAuthModalOpen,
      logoutGoogle: s.logoutGoogle,
      syncYtmPlaylists: s.syncYtmPlaylists,
      goBack: s.goBack,
      setTab: s.setTab,
    }))
  );
  const t = useT(settings.language);
  const [input, setInput] = useState(searchQuery);
  const [accountMenu, setAccountMenu] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lens = useLens<HTMLFormElement>(15, 26);
  const accountRef = useRef<HTMLDivElement | null>(null);
  const closeAccountMenu = useCallback(() => setAccountMenu(false), []);
  useDismiss(accountRef, accountMenu, closeAccountMenu);

  // Searches started elsewhere (history chips, mood links) must show up in the box too.
  useEffect(() => {
    setInput(searchQuery);
  }, [searchQuery]);

  // Phones have no sign-in window (Google blocks it in apps): Settings explains the options.
  const openSignIn = () => {
    if (isMobile) setTab("settings");
    else setAuthModalOpen(true);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyK") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (input.trim()) {
      void runSearch(input);
      // Hides the on-screen keyboard after submitting.
      inputRef.current?.blur();
    }
  };

  return (
    <header className="titlebar">
      <div className="titlebar-left">
        <button
          className="icon-btn"
          onClick={goBack}
          disabled={tabHistory.length === 0}
          style={{ opacity: tabHistory.length ? 1 : 0.3 }}
          title={t.tipBack}
          aria-label={t.tipBack}
        >
          <ChevronLeft size={17} />
        </button>

        <form ref={lens} className="search-box" onSubmit={handleSubmit}>
          <Search size={14} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
          <input
            ref={inputRef}
            type="text"
            enterKeyHint="search"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={t.searchPlaceholder}
            aria-label={t.searchPlaceholder}
          />
          {input ? (
            <button
              type="button"
              onClick={() => setInput("")}
              style={{ color: "var(--text-muted)", display: "grid", placeItems: "center" }}
            >
              <X size={13} />
            </button>
          ) : (
            <span className="kbd-hint">Ctrl K</span>
          )}
        </form>
      </div>

      <div className="titlebar-right">
        {updateInfo?.hasUpdate && (
          <button
            className="chrome-pill on"
            onClick={() => void useAppStore.getState().installUpdate()}
            title={`${t.updateAvailable}: v${updateInfo.latestVersion}`}
          >
            <Download size={13} />
            <span>v{updateInfo.latestVersion}</span>
          </button>
        )}

        <button
          className={`chrome-pill ${settings.island.enabled ? "on" : ""}`}
          onClick={() => void toggleIsland()}
          title={t.islandTooltip}
        >
          <span className={`status-dot ${settings.island.enabled ? "live" : ""}`} />
          <span>Dynamic Island</span>
        </button>

        <div style={{ position: "relative" }} ref={accountRef}>
          <button
            className={`chrome-pill ${playback.loggedIn ? "on" : ""}`}
            onClick={() => {
              if (playback.loggedIn) setAccountMenu((v) => !v);
              else openSignIn();
            }}
          >
            {playback.accountAvatar ? (
              <img
                src={playback.accountAvatar}
                alt=""
                className="avatar-sm"
                referrerPolicy="no-referrer"
              />
            ) : playback.loggedIn ? (
              <UserCheck size={13} />
            ) : (
              <LogIn size={13} />
            )}
            <span>
              {playback.loggedIn
                ? playback.accountName || t.connectedGoogle
                : t.signInGoogle}
            </span>
          </button>

          <AnimatePresence>
            {accountMenu && playback.loggedIn && (
              <motion.div
                className="context-menu"
                style={{ position: "absolute", top: 38, right: 0, minWidth: 210 }}
                initial={{ opacity: 0, y: -6, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -6, scale: 0.96 }}
                transition={{ duration: 0.16 }}
                onMouseLeave={() => setAccountMenu(false)}
              >
                <button
                  className="context-item"
                  onClick={() => {
                    void syncYtmPlaylists();
                    setAccountMenu(false);
                  }}
                >
                  <RefreshCw size={14} /> {t.syncPlaylists}
                </button>
                <button
                  className="context-item"
                  onClick={() => {
                    setAccountMenu(false);
                    openSignIn();
                  }}
                >
                  <LogIn size={14} />{" "}
                  {settings.language === "en" ? "Switch account" : "Сменить аккаунт"}
                </button>
                <div className="context-sep" />
                <button
                  className="context-item"
                  style={{ color: "#fb7185" }}
                  onClick={() => {
                    void logoutGoogle();
                    setAccountMenu(false);
                  }}
                >
                  <LogOut size={14} /> {settings.language === "en" ? "Sign out" : "Выйти"}
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div className="win-controls">
          <button
            className="win-btn"
            onClick={() => api.windowControls.minimize()}
            title={t.tipMinimize}
            aria-label={t.tipMinimize}
          >
            <Minus size={14} />
          </button>
          <button
            className="win-btn"
            onClick={() => api.windowControls.toggleMaximize()}
            title={t.tipMaximize}
            aria-label={t.tipMaximize}
          >
            <Square size={11} />
          </button>
          <button
            className="win-btn close"
            onClick={() => api.windowControls.close()}
            title={t.tipClose}
            aria-label={t.tipClose}
          >
            <X size={14} />
          </button>
        </div>
      </div>
    </header>
  );
};
