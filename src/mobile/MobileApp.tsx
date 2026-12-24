import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { House, Library, Search, Settings, Users } from "lucide-react";
import { FriendsView } from "../components/views/FriendsView";
import { useSocial } from "../social/social";
import { useAppStore } from "../store/useAppStore";
import type { CollectionDetail, NavTab } from "../types/music";
import { pushLayer, removeLayers } from "./backStack";
import { MiniPlayer } from "./MiniPlayer";
import { MusicField } from "../components/Live";
import { useLens } from "../components/Glass";
import { NowPlayingSheet } from "./NowPlayingSheet";
import { EqSheet, QueueSheet, SleepSheet, TrackActionsSheet } from "./sheets";
import {
  CollectionPage,
  HomePage,
  ImportPage,
  LibraryPage,
  SearchPage,
  SettingsPage,
} from "./pages";
import { useStrings } from "./strings";
import "./mobile.css";

type RootTab = "home" | "search" | "library" | "friends" | "settings";
const ROOT_TABS: RootTab[] = ["home", "search", "library", "friends", "settings"];
const isRoot = (t: NavTab): t is RootTab => (ROOT_TABS as string[]).includes(t);
const pageKeyOf = (tab: NavTab, colId: string) => (tab === "collection" ? `collection:${colId}` : tab);

interface PageEntry {
  tab: NavTab;
  colId: string;
  col: CollectionDetail | null;
  layer: number;
}

/**
 * Phone UI. Pages follow the store's activeTab (store actions such as openCollection or
 * runSearch switch it), so the same data/actions drive both UIs. "now-playing" / "lyrics"
 * are not pages here: they open the full-screen player sheet.
 *
 * Back (see backStack.ts): a root tab other than Home has one entry (Back -> Home); every
 * sub-page (collection, import) has one entry (Back -> previous page); sheets add their own.
 */
const MobileApp: React.FC = () => {
  const activeTab = useAppStore((s) => s.activeTab);
  const bootstrap = useAppStore((s) => s.bootstrap);
  const collectionId = useAppStore((s) => s.activeCollection?.id ?? "");
  const hasTrack = useAppStore((s) => !!s.playback.track);
  const setTab = useAppStore((s) => s.setTab);
  const goBack = useAppStore((s) => s.goBack);
  const { t, m } = useStrings();
  const lens = useLens<HTMLElement>(26, 48);

  const [playerOpen, setPlayerOpen] = useState(false);
  const [lyricsMode, setLyricsMode] = useState(false);
  const [sleepOpen, setSleepOpen] = useState(false);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    document.documentElement.classList.add("m-root");
    return () => document.documentElement.classList.remove("m-root");
  }, []);

  /* ---------------- page navigation <-> history entries ---------------- */
  // Root tab other than Home: one entry (Back -> Home). Every sub-page visit: one entry each,
  // kept here with the collection it showed, because the store's setTab() doesn't record
  // collection -> collection moves (artist -> album -> related artist...).
  const rootLayer = useRef<number | null>(null);
  const lastRoot = useRef<RootTab>("home");
  const pages = useRef<PageEntry[]>([]);
  /** Key of a page change made by Back itself, which must not push a new entry. */
  const expectKey = useRef<string | null>(null);
  /** The page actually shown (never now-playing / lyrics). */
  const [page, setPage] = useState<NavTab>(isRoot(activeTab) ? activeTab : "home");

  useEffect(() => {
    if (activeTab === "now-playing" || activeTab === "lyrics") {
      setLyricsMode(activeTab === "lyrics");
      setPlayerOpen(true);
      const st = useAppStore.getState();
      const prev = st.tabHistory[st.tabHistory.length - 1] ?? "home";
      expectKey.current = pageKeyOf(prev, collectionId);
      goBack(); // put back the page underneath
      return;
    }
    setPage(activeTab);
    const key = pageKeyOf(activeTab, collectionId);
    if (expectKey.current !== null) {
      const expected = expectKey.current;
      expectKey.current = null;
      if (expected === key) return;
    }

    if (isRoot(activeTab)) {
      lastRoot.current = activeTab;
      const drop = pages.current.map((p) => p.layer);
      pages.current = [];
      if (activeTab === "home" && rootLayer.current !== null) {
        drop.push(rootLayer.current);
        rootLayer.current = null;
      }
      removeLayers(drop);
      if (activeTab !== "home" && rootLayer.current === null) {
        rootLayer.current = pushLayer(() => {
          rootLayer.current = null;
          lastRoot.current = "home";
          navigateBackTo("home", null);
        });
      }
      return;
    }

    const top = pages.current[pages.current.length - 1];
    const snapshot = useAppStore.getState().activeCollection;
    if (activeTab === "collection" && top?.tab === "collection") {
      if (top.colId === collectionId) return;
      // openCollection() first clears the collection (id ""), then fills it in.
      if (top.colId === "" && collectionId !== "") {
        top.colId = collectionId;
        top.col = snapshot;
        return;
      }
    } else if (top?.tab === activeTab && activeTab !== "collection") {
      return;
    }

    const entry: PageEntry = { tab: activeTab, colId: collectionId, col: snapshot, layer: 0 };
    entry.layer = pushLayer(() => {
      pages.current = pages.current.filter((p) => p !== entry);
      const below = pages.current[pages.current.length - 1];
      if (below) navigateBackTo(below.tab, below.tab === "collection" ? below : null);
      else navigateBackTo(lastRoot.current, null);
    });
    pages.current.push(entry);

    function navigateBackTo(tab: NavTab, colEntry: PageEntry | null) {
      const st = useAppStore.getState();
      const curKey = pageKeyOf(st.activeTab, st.activeCollection?.id ?? "");
      const nextKey = pageKeyOf(tab, colEntry?.colId ?? st.activeCollection?.id ?? "");
      if (curKey !== nextKey) expectKey.current = nextKey;
      if (colEntry) useAppStore.setState({ activeCollection: colEntry.col, collectionLoading: false });
      st.setTab(tab);
    }
  }, [activeTab, collectionId, goBack]);

  /* ---------------- scroll position per page ---------------- */
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollMemo = useRef<Record<string, number>>({});
  const pageKey = pageKeyOf(page, collectionId);
  const pageKeyRef = useRef(pageKey);
  pageKeyRef.current = pageKey;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = scrollMemo.current[pageKey] ?? 0;
  }, [pageKey]);

  const openPlayer = useCallback(() => {
    setLyricsMode(false);
    setPlayerOpen(true);
  }, []);

  const navItems: { id: RootTab; label: string; icon: React.ReactNode }[] = [
    { id: "home", label: t.navHome, icon: <House size={22} /> },
    { id: "search", label: m.navSearch, icon: <Search size={22} /> },
    { id: "library", label: t.navLibrary, icon: <Library size={22} /> },
    { id: "friends", label: t.navFriends, icon: <Users size={22} /> },
    { id: "settings", label: t.navSettings, icon: <Settings size={22} /> },
  ];
  // Sub-pages keep the tab they were opened from highlighted.
  const unreadTotal = useSocial((s) => Object.values(s.unread).reduce((a, b) => a + b, 0));
  const navActive: RootTab = isRoot(page) ? page : lastRoot.current;

  return (
    <div className={`m-app ${hasTrack ? "has-mini" : ""}`}>
      <MusicField />
      <main
        ref={scrollRef}
        className="m-scroll"
        onScroll={(e) => {
          const top = e.currentTarget.scrollTop;
          scrollMemo.current[pageKeyRef.current] = top;
          e.currentTarget.parentElement?.toggleAttribute("data-scrolled", top > 8);
        }}
      >
        {page === "home" && <HomePage />}
        {page === "search" && <SearchPage />}
        {page === "library" && <LibraryPage />}
        {page === "settings" && <SettingsPage />}
        {page === "collection" && <CollectionPage />}
        {page === "import" && <ImportPage />}
        {page === "friends" && (
          <div className="m-page m-friends">
            <FriendsView />
          </div>
        )}
      </main>

      <div className="m-dock">
        <MiniPlayer onOpen={openPlayer} />
        <nav ref={lens} className="m-nav">
          <span
            className="m-nav-bubble"
            aria-hidden="true"
            style={{ "--at": navItems.findIndex((n) => n.id === navActive), "--of": navItems.length } as React.CSSProperties}
          />
          {navItems.map((n) => (
            <button
              key={n.id}
              className={`m-nav-item ${navActive === n.id ? "active" : ""}`}
              aria-current={navActive === n.id ? "page" : undefined}
              onClick={() => {
                if (page === n.id) {
                  scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                } else {
                  setTab(n.id);
                }
              }}
            >
              <span className="m-nav-icon">
                {n.icon}
                {n.id === "friends" && unreadTotal > 0 && <span className="m-nav-dot" aria-label="Новые сообщения" />}
              </span>
              <span className="m-nav-label">{n.label}</span>
            </button>
          ))}
        </nav>
      </div>

      <NowPlayingSheet
        open={playerOpen}
        onClose={() => setPlayerOpen(false)}
        lyricsMode={lyricsMode}
        setLyricsMode={setLyricsMode}
        onQueue={() => useAppStore.getState().setQueueOpen(true)}
        onSleep={() => setSleepOpen(true)}
        onEq={() => useAppStore.getState().setEqOpen(true)}
      />
      <QueueSheet />
      <EqSheet />
      <SleepSheet open={sleepOpen} onClose={() => setSleepOpen(false)} />
      <TrackActionsSheet />
      <Toasts />
    </div>
  );
};

const Toasts: React.FC = () => {
  const toasts = useAppStore((s) => s.toasts);
  if (!toasts.length) return null;
  return (
    <div className="m-toasts" aria-live="polite">
      {toasts.map((tt) => (
        <div key={tt.id} className={`m-toast ${tt.tone ?? ""}`}>
          {tt.text}
        </div>
      ))}
    </div>
  );
};

export default MobileApp;
