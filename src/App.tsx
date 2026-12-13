import React, { useEffect } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useAppStore } from "./store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useProgressStore } from "./store/useProgressStore";
import { TitleBar } from "./components/TitleBar";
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

export const App: React.FC = () => {
  const {
    activeTab,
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
      setEqOpen: s.setEqOpen,
    }))
  );

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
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
      } else if (e.code === "KeyQ") {
        setQueueOpen(!queueOpen);
      } else if (e.code === "KeyE") {
        setEqOpen(!eqOpen);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay, toggleMute, seekTo, activeTab, setTab, queueOpen, setQueueOpen, eqOpen, setEqOpen]);

  return (
    <div className="app-shell">
      {/* Zero-lag GPU-accelerated dynamic Ambient Glow canvas */}
      <div className="ambient-canvas" aria-hidden="true">
        <div className="ambient-glow-layer" />
      </div>

      <Sidebar />
      <TitleBar />

      <main className={`content-stage ${activeTab === "now-playing" ? "no-pad" : ""}`}>
        <AnimatePresence mode="wait">
          <motion.div
            key={activeTab}
            style={{ height: activeTab === "now-playing" ? "100%" : "auto" }}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          >
            {activeTab === "home" && <HomeView />}
            {activeTab === "search" && <SearchView />}
            {activeTab === "now-playing" && <NowPlayingView />}
            {activeTab === "lyrics" && <LyricsView />}
            {activeTab === "library" && <LibraryView />}
            {activeTab === "collection" && <CollectionView />}
            {activeTab === "settings" && <SettingsView />}
            {activeTab === "import" && <ImportView />}
          </motion.div>
        </AnimatePresence>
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
