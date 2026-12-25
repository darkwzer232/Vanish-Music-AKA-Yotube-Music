import React, { Suspense, lazy, useEffect, useLayoutEffect, useRef } from "react";
import { VisiblePlayer } from "./components/VisiblePlayer";
import { motion } from "motion/react";
import { isMobile } from "./lib/platform";
import { useAppStore } from "./store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useProgressStore } from "./store/useProgressStore";
import { TitleBar } from "./components/TitleBar";
import { MusicField } from "./components/Live";
import { Sidebar } from "./components/Sidebar";
import { PlayerBar } from "./components/PlayerBar";
import { MobileNav } from "./components/MobileNav";
import { QueueDrawer } from "./components/QueueDrawer";
import { EqualizerPanel } from "./components/EqualizerPanel";
import { GoogleAuthModal } from "./components/GoogleAuthModal";
import { ContextMenu } from "./components/ContextMenu";
import { ToastStack } from "./components/ToastStack";
import { HomeView } from "./components/views/HomeView";
import { SearchView } from "./components/views/SearchView";
import { NowPlayingView } from "./components/views/NowPlayingView";
import { LyricsView } from "./components/views/LyricsView";
import { LibraryView } from "./components/views/LibraryView";
import { CollectionView } from "./components/views/CollectionView";
import { SettingsView } from "./components/views/SettingsView";
import { ImportView } from "./components/views/ImportView";
import { FriendsView } from "./components/views/FriendsView";
import { SocialBoot } from "./social/SocialBoot";
import { FxBackdrop } from "./components/FxBackdrop";
import { KaraokeMode } from "./components/KaraokeMode";
import type { NavTab } from "./types/music";

// The phone UI is its own tree (and its own CSS chunk), loaded only on Android.
const MobileApp = lazy(() => import("./mobile/MobileApp"));

export const App: React.FC = () => (
  <>
    <VisiblePlayer />
    <FxBackdrop />
    {isMobile ? (
      <Suspense fallback={null}>
        <MobileApp />
      </Suspense>
    ) : (
      <DesktopApp />
    )}
    <KaraokeMode />
    <SocialBoot />
  </>
);

const DesktopApp: React.FC = () => {
  const {
    activeTab, focusMode,
    bootstrap,
    togglePlay,
    toggleMute,
    seekTo,
    setTab,
    queueOpen,
    setQueueOpen,
    eqOpen,
    setEqOpen,
  } = useAppStore(
    useShallow((s) => ({
      activeTab: s.activeTab,
      bootstrap: s.bootstrap,
      togglePlay: s.togglePlay,
      toggleMute: s.toggleMute,
      seekTo: s.seekTo,
      setTab: s.setTab,
      queueOpen: s.queueOpen,
      setQueueOpen: s.setQueueOpen,
      eqOpen: s.eqOpen,
      focusMode: s.focusMode,
      setEqOpen: s.setEqOpen,
    }))
  );

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        if (target && target.tagName === "BUTTON") target.blur();
        void togglePlay();
      } else if (e.code === "KeyM") {
        void toggleMute();
      } else if (e.code === "ArrowRight") {
        void seekTo(useProgressStore.getState().currentTime + 5);
      } else if (e.code === "ArrowLeft") {
        void seekTo(Math.max(0, useProgressStore.getState().currentTime - 5));
      } else if (e.code === "KeyY") {
        setTab(activeTab === "lyrics" ? "now-playing" : "lyrics");
      } else if (e.code === "KeyK") {
        const s = useAppStore.getState();
        s.setKaraokeOpen(!s.karaokeOpen);
      } else if (e.code === "KeyF") {
        const s = useAppStore.getState();
        s.setFocusMode(!(s.focusMode && s.activeTab === "now-playing"));
      } else if (e.code === "Escape") {
        const s = useAppStore.getState();
        if (s.focusMode && !s.queueOpen && !s.eqOpen && !s.karaokeOpen) s.setFocusMode(false);
      } else if (e.code === "KeyQ") {
        setQueueOpen(!queueOpen);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay, toggleMute, seekTo, activeTab, setTab, queueOpen, setQueueOpen, eqOpen, setEqOpen]);

  // Each tab keeps its own scroll position; a tab seen for the first time starts at the top.
  const stageRef = useRef<HTMLElement | null>(null);
  const scrollByTab = useRef<Partial<Record<NavTab, number>>>({});
  const tabRef = useRef(activeTab);
  tabRef.current = activeTab;
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (el) el.scrollTop = scrollByTab.current[activeTab] ?? 0;
  }, [activeTab]);

  return (
    <div className={`app-shell ${focusMode && activeTab === "now-playing" ? "focus" : ""}`}>
      <div className="ambient-canvas" aria-hidden="true">
        <MusicField />
      </div>

      <Sidebar />
      <TitleBar />

      <main
        ref={stageRef}
        className={`content-stage ${activeTab === "now-playing" ? "no-pad" : ""}`}
        onScroll={(e) => {
          scrollByTab.current[tabRef.current] = e.currentTarget.scrollTop;
        }}
      >
        {/* No exit animation: the new tab shows at once (mode="wait" added ~200 ms per switch). */}
        <motion.div
          key={activeTab}
          style={{ height: activeTab === "now-playing" || activeTab === "friends" ? "100%" : "auto" }}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        >
          {activeTab === "home" && <HomeView />}
          {activeTab === "search" && <SearchView />}
          {activeTab === "now-playing" && <NowPlayingView />}
          {activeTab === "lyrics" && <LyricsView />}
          {activeTab === "library" && <LibraryView />}
          {activeTab === "collection" && <CollectionView />}
          {activeTab === "settings" && <SettingsView />}
          {activeTab === "import" && <ImportView />}
          {activeTab === "friends" && <FriendsView />}
        </motion.div>
      </main>

      <PlayerBar />
      <MobileNav />
      <QueueDrawer />
      <EqualizerPanel />
      <GoogleAuthModal />
      <ContextMenu />
      <ToastStack />
    </div>
  );
};
