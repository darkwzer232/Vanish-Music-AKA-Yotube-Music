import { useAlerts } from "../social/alerts";
import { isMobile } from "../lib/platform";
import { create } from "zustand";
import {
  api,
  DEFAULT_LIBRARY,
  DEFAULT_PLAYBACK,
  DEFAULT_SETTINGS,
  isElectronEnv,
} from "../lib/bridge";
import { chooseOriginal, knownOriginal } from "../lib/originals";
import { useProgressStore, type PlaybackTick } from "./useProgressStore";
import { extractDominantRgb } from "../lib/colorExtract";
import { applyThemeAttrs, fontFace, isLightFrame } from "../lib/themes";
import { createSettingsQueue, type SettingsEdit } from "../lib/settingsQueue";
import { findActiveLyricIndex, hexToRgb } from "../lib/format";
import type {
  AppSettings,
  CollectionDetail,
  ContextMenuState,
  HomeShelf,
  LibraryData,
  LyricsResponse,
  NavTab,
  PlaybackState,
  SearchResponse,
  ToastItem,
  Track,
  UpdateInfo,
} from "../types/music";

interface AppStoreState {
  initialized: boolean;
  activeTab: NavTab;
  tabHistory: NavTab[];
  settings: AppSettings;
  library: LibraryData;
  /** Ids of library.favorites, kept in step with `library` (O(1) "is it liked?" for rows). */
  favoriteIds: Set<string>;
  playback: PlaybackState;

  homeShelves: HomeShelf[];
  homeLoading: boolean;
  homeError: string | null;
  activeMood: string;

  searchQuery: string;
  searchResult: SearchResponse | null;
  searchLoading: boolean;

  activeCollection: CollectionDetail | null;
  collectionLoading: boolean;

  queue: Track[];
  queueIndex: number;
  queueOpen: boolean;
  eqOpen: boolean;
  karaokeOpen: boolean;
  /** Only the song on screen: no rail, no search. */
  focusMode: boolean;
  /** A full-screen game is in front: everything that moves rests. */
  gaming: boolean;
  authModalOpen: boolean;

  lyrics: LyricsResponse | null;
  lyricsLoading: boolean;
  activeLyricIndex: number;

  sleepTimerEndMs: number | null;
  sleepAtTrackEnd: boolean;

  updateInfo: UpdateInfo | null;
  /** 0..1 while an update downloads. */
  updateProgress: number | null;
  contextMenu: ContextMenuState | null;
  toasts: ToastItem[];

  bootstrap: () => Promise<void>;
  setTab: (tab: NavTab) => void;
  goBack: () => void;
  loadHome: (moodKey?: string) => Promise<void>;
  runSearch: (query: string) => Promise<void>;
  openCollection: (browseId: string, kind: string) => Promise<void>;
  openLocalPlaylist: (playlistId: string) => void;

  playTrack: (
    track: Track,
    newQueue?: Track[],
    startSec?: number,
    options?: { disableShuffle?: boolean; queueIndexHint?: number; paused?: boolean }
  ) => Promise<void>;
  togglePlay: () => Promise<void>;
  nextTrack: () => Promise<void>;
  prevTrack: () => Promise<void>;
  seekTo: (sec: number) => Promise<void>;
  setVolume: (vol: number) => Promise<void>;
  toggleMute: () => Promise<void>;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  setPlaybackRate: (rate: number) => Promise<void>;

  addToQueue: (track: Track, playNext?: boolean) => void;
  removeFromQueue: (index: number) => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  clearQueue: () => void;
  startRadioFromTrack: (track: Track) => Promise<void>;
  /** Finds the uncensored version of a song, or goes back to its own. */
  toggleOriginal: (track: Track) => Promise<void>;
  setQueueOpen: (open: boolean) => void;
  setEqOpen: (open: boolean) => void;
  setKaraokeOpen: (open: boolean) => void;
  setFocusMode: (on: boolean) => void;
  setAuthModalOpen: (open: boolean) => void;
  updateEqualizer: (next: AppSettings["equalizer"]) => Promise<void>;

  toggleFavorite: (track: Track) => Promise<void>;
  /** Resolves false when nothing was created (empty name or a failed save). */
  createPlaylist: (name: string, description?: string) => Promise<boolean>;
  addToPlaylist: (playlistId: string, track: Track) => Promise<void>;
  removeFromPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  deletePlaylist: (playlistId: string) => Promise<void>;
  clearHistory: () => Promise<void>;
  syncYtmPlaylists: () => Promise<void>;

  /** Applies at once, saves behind; resolves to whether it was saved. */
  changeSettings: (edit: SettingsEdit) => Promise<boolean>;
  /** Waits for changes still being saved; false when that failed. */
  settingsSaved: () => Promise<boolean>;
  toggleIsland: () => Promise<void>;
  openGoogleLogin: (route?: "ytm-first" | "direct") => Promise<void>;
  logoutGoogle: () => Promise<void>;
  importGoogleCookies: (raw: string) => Promise<boolean>;
  checkUpdates: (quiet?: boolean) => Promise<void>;
  installUpdate: () => Promise<void>;

  setSleepTimer: (minutes: number | "end" | null) => void;
  openContextMenu: (x: number, y: number, track: Track) => void;
  closeContextMenu: () => void;
  pushToast: (text: string, tone?: ToastItem["tone"]) => void;
  applyExternalPlayback: (pb: PlaybackState) => void;
}

let lastLyricsTrackId = "";
let lastAccentTrackId = "";
let previewTicker: number | null = null;
let playIntentSeq = 0;
let lastPlayStartedAt = 0;
let collectionRequestSeq = 0;
// Drop stale responses when the user switches mood / searches again before the old request ends.
let homeRequestSeq = 0;
let searchRequestSeq = 0;
// bootstrap() awaits IPC before flipping `initialized`, so two quick calls (React StrictMode
// double-invokes effects in dev) both registered every IPC listener -> e.g. "track-ended"
// handled twice = two tracks skipped. Share one in-flight promise instead.
let bootstrapPromise: Promise<void> | null = null;
/** Guests of a listen-together room: the host picks the next track, not our queue. */
let trackEndGuard: (() => boolean) | null = null;
export const setTrackEndGuard = (guard: (() => boolean) | null) => {
  trackEndGuard = guard;
};
// Track ids already played in the current shuffle cycle (true shuffle instead of random-with-repeats)
const shufflePlayed = new Set<string>();
let pendingEq: AppSettings["equalizer"] | null = null;
let eqFlushTimer: number | null = null;

type Rgb = [number, number, number];
const DEFAULT_ACCENT: Rgb = [255, 138, 76];
/** The cover's own colour. `playback.accentRgb` is what every window shows, so it holds the fixed
 *  colour while one is chosen, and going back to "from the cover" needs the original. */
let coverRgb: Rgb = DEFAULT_ACCENT;
let sentAccent = "";

const accentOf = (settings: AppSettings): Rgb =>
  settings.accentMode === "custom" ? hexToRgb(settings.accentColor) : coverRgb;

/** Shows settings in this window and tells the player (and so the island) about a new accent. */
function showSettings(set: StoreSet, settings: AppSettings) {
  const accentRgb = accentOf(settings);
  set((s) => ({ settings, playback: { ...s.playback, accentRgb } }));
  applyThemeToDom(settings);
  if (sentAccent === accentRgb.join()) return;
  sentAccent = accentRgb.join();
  void api.syncUiMetadata({ accentRgb });
}

const settingsQueue = createSettingsQueue({
  current: () => useAppStore.getState().settings,
  load: () => api.getSettings(),
  save: (settings) => api.saveSettings(settings),
  show: (settings) => {
    // The equaliser and the speed have their own saving, and may be ahead of what is stored.
    const { equalizer, playbackRate } = useAppStore.getState().settings;
    showSettings(useAppStore.setState, { ...settings, equalizer, playbackRate });
  },
  failed: (err) => useAppStore.getState().pushToast(errorText(err), "error"),
});

function applyThemeToDom(settings: AppSettings) {
  const root = document.documentElement;
  applyThemeAttrs(settings);
  if (isMobile) api.systemBars(isLightFrame(settings));
  const face = fontFace(settings.fontFamily);
  for (const name of ["--font-main", "--font-display"]) {
    // No choice made: the theme's own fonts, from the stylesheet.
    if (face) root.style.setProperty(name, face);
    else root.style.removeProperty(name);
  }
  const rgb = accentOf(settings);
  root.style.setProperty("--accent-r", String(rgb[0]));
  root.style.setProperty("--accent-g", String(rgb[1]));
  root.style.setProperty("--accent-b", String(rgb[2]));
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function favoriteIdSet(lib: LibraryData): Set<string> {
  return new Set(lib.favorites.map((f) => f.id));
}

export const useAppStore = create<AppStoreState>((rawSet, get) => {
  // Every library change also refreshes favoriteIds, wherever it is set from.
  const set: StoreSet = (partial) =>
    rawSet((s) => {
      const next = typeof partial === "function" ? partial(s) : partial;
      if (next.library && next.library !== s.library) {
        return { ...next, favoriteIds: favoriteIdSet(next.library) };
      }
      return next;
    });
  return {
  initialized: false,
  activeTab: "home",
  tabHistory: [],
  settings: DEFAULT_SETTINGS,
  library: DEFAULT_LIBRARY,
  favoriteIds: favoriteIdSet(DEFAULT_LIBRARY),
  playback: DEFAULT_PLAYBACK,

  homeShelves: [],
  homeLoading: false,
  homeError: null,
  activeMood: "all",

  searchQuery: "",
  searchResult: null,
  searchLoading: false,

  activeCollection: null,
  collectionLoading: false,

  queue: DEFAULT_LIBRARY.lastSession.queue,
  queueIndex: DEFAULT_LIBRARY.lastSession.queueIndex,
  queueOpen: false,
  eqOpen: false,
  karaokeOpen: false,
  focusMode: false,
  gaming: false,
  authModalOpen: false,

  lyrics: null,
  lyricsLoading: false,
  activeLyricIndex: -1,

  sleepTimerEndMs: null,
  sleepAtTrackEnd: false,

  updateInfo: null,
  updateProgress: null,
  contextMenu: null,
  toasts: [],

  bootstrap: () => {
    if (!bootstrapPromise) {
      bootstrapPromise = runBootstrap(get, set).catch((err) => {
        bootstrapPromise = null; // allow retry
        throw err;
      });
    }
    return bootstrapPromise;
  },

  setTab: (tab) => {
    const cur = get().activeTab;
    if (cur === tab) return;
    set((s) => ({
      activeTab: tab,
      tabHistory: [...s.tabHistory.slice(-14), cur],
    }));
  },

  goBack: () => {
    const hist = get().tabHistory;
    if (!hist.length) return;
    const prev = hist[hist.length - 1];
    set({ activeTab: prev, tabHistory: hist.slice(0, -1) });
  },

  loadHome: async (moodKey) => {
    const mood = moodKey ?? get().activeMood;
    const reqSeq = ++homeRequestSeq;
    set({ homeLoading: true, homeError: null, activeMood: mood });
    try {
      if (mood !== "all") {
        const moodQueries: Record<string, string> = {
          focus: "lofi focus instrumental coding",
          energy: "energetic electronic phonk workout",
          chill: "chill ambient night drive",
          commute: "night road indie synthwave",
        };
        const res = await api.searchMusic(moodQueries[mood] || mood);
        if (reqSeq !== homeRequestSeq) return;
        const moodShelves: HomeShelf[] = [];
        if (res.tracks.length) {
          moodShelves.push({
            id: `mood_tracks_${mood}`,
            title: get().settings.language === "en" ? "Picked for your mood" : "Подобрано под настроение",
            subtitle: null,
            layout: "compact-grid",
            items: res.tracks.slice(0, 8).map((tr) => ({
              id: tr.id,
              itemType: "track",
              title: tr.title,
              subtitle: tr.artist,
              thumbnail: tr.thumbnail,
              track: tr,
            })),
          });
        }
        if (res.playlists.length) {
          moodShelves.push({
            id: `mood_playlists_${mood}`,
            title: get().settings.language === "en" ? "Playlists" : "Плейлисты",
            subtitle: null,
            layout: "playlist-row",
            items: res.playlists.slice(0, 10),
          });
        }
        set({ homeShelves: moodShelves, homeLoading: false });
        return;
      }

      const shelves = await api.fetchHomeFeed();
      if (reqSeq !== homeRequestSeq) return;
      set({ homeShelves: shelves, homeLoading: false });
    } catch (err) {
      if (reqSeq !== homeRequestSeq) return;
      set({ homeLoading: false, homeError: String(err) });
    }
  },

  runSearch: async (query) => {
    const clean = query.trim();
    if (!clean) return;
    const reqSeq = ++searchRequestSeq;
    set({ searchQuery: clean, searchLoading: true });
    get().setTab("search");
    try {
      const res = await api.searchMusic(clean);
      if (reqSeq !== searchRequestSeq) return;
      // Same rule the backend uses to save the history, so no getLibrary() round trip.
      set((s) => ({
        searchResult: res,
        searchLoading: false,
        library: {
          ...s.library,
          searchHistory: [
            clean,
            ...s.library.searchHistory.filter((x) => x.toLowerCase() !== clean.toLowerCase()),
          ].slice(0, 20),
        },
      }));
    } catch (err) {
      if (reqSeq !== searchRequestSeq) return;
      set({ searchLoading: false });
      get().pushToast(String(err), "error");
    }
  },

  openCollection: async (browseId, kind) => {
    const reqSeq = ++collectionRequestSeq;
    set({ collectionLoading: true, activeCollection: null });
    get().setTab("collection");
    try {
      const detail = await api.fetchCollection(browseId, kind);
      if (reqSeq !== collectionRequestSeq) return;
      set({ activeCollection: detail, collectionLoading: false });
    } catch (err) {
      if (reqSeq !== collectionRequestSeq) return;
      set({ collectionLoading: false });
      get().pushToast(String(err), "error");
    }
  },

  openLocalPlaylist: (playlistId) => {
    const pl = get().library.playlists.find((p) => p.id === playlistId);
    if (!pl) return;
    if (pl.isYtmSynced && pl.browseId && pl.tracks.length === 0) {
      void get().openCollection(pl.browseId, "playlist");
      return;
    }
    set({
      collectionLoading: false,
      activeCollection: {
        id: pl.id,
        kind: "playlist",
        title: pl.name,
        subtitle: pl.description || `${pl.tracks.length} треков`,
        description: pl.description,
        thumbnail: pl.cover || pl.tracks[0]?.thumbnail || "",
        tracks: pl.tracks,
        related: [],
      },
    });
    get().setTab("collection");
  },

  playTrack: async (track, newQueue, startSec = 0, options) => {
    const intent = ++playIntentSeq;
    const paused = Boolean(options?.paused);
    if (newQueue && newQueue !== get().queue) shufflePlayed.clear();
    lastPlayStartedAt = Date.now();

    let queue = newQueue ? [...newQueue] : [...get().queue];
    let idx =
      typeof options?.queueIndexHint === "number" &&
      queue[options.queueIndexHint]?.id === track.id
        ? options.queueIndexHint
        : queue.findIndex((t) => t.id === track.id);
    if (idx === -1) {
      queue = [track, ...queue];
      idx = 0;
    }
    const isFav = get().favoriteIds.has(track.id);
    const shouldClearShuffle = Boolean(options?.disableShuffle && get().playback.shuffle);

    set((s) => ({
      queue,
      queueIndex: idx,
      playback: {
        ...s.playback,
        track,
        currentTime: startSec,
        duration: track.durationSec || 0,
        isPlaying: !paused,
        isBuffering: !paused && isElectronEnv(),
        isFavorite: isFav,
        currentLyric: null,
        shuffle: shouldClearShuffle ? false : s.playback.shuffle,
      },
    }));
    useProgressStore.getState().setTick({
      currentTime: startSec,
      duration: track.durationSec || 0,
      isPlaying: !paused,
      isBuffering: !paused && isElectronEnv(),
    });

    if (shouldClearShuffle) {
      void api.syncUiMetadata({ shuffle: false });
    }
    void api.playTrack(track, startSec, !paused).catch(() => {
      if (intent !== playIntentSeq) return;
      set((s) => ({ playback: { ...s.playback, isPlaying: false, isBuffering: false } }));
      useProgressStore.getState().setTick({ isPlaying: false, isBuffering: false });
      get().pushToast(get().settings.language === "en" ? "Cannot open this track" : "Не удалось открыть трек", "error");
    });
    void api.saveSession(queue, idx);
    void fetchTrackSideEffects(track, get, set);
  },

  togglePlay: async () => {
    const pb = get().playback;
    if (!pb.track) {
      const first = get().queue[0] || get().homeShelves[0]?.items.find((i) => i.track)?.track;
      if (first) await get().playTrack(first);
      return;
    }
    // Always read live playing state from useProgressStore (matches the Play/Pause button on screen!)
    const currentlyPlaying = useProgressStore.getState().isPlaying;
    const nextPlaying = !currentlyPlaying;
    set((s) => ({ playback: { ...s.playback, isPlaying: nextPlaying, isBuffering: false } }));
    useProgressStore.getState().setTick({ isPlaying: nextPlaying, isBuffering: false });
    await api.togglePlay(nextPlaying);
  },

  nextTrack: async () => {
    const { queue, queueIndex, playback, settings } = get();
    if (!queue.length) return;

    if (playback.repeatMode === "one" && playback.track) {
      await get().seekTo(0);
      if (!playback.isPlaying) await get().togglePlay();
      return;
    }

    let nextIdx = queueIndex + 1;
    if (playback.shuffle && queue.length > 1) {
      // Each track once per cycle. The old Math.random() pick repeated songs and, since the
      // index was always < queue.length, a shuffled queue never finished (radio/repeat-off ignored).
      if (playback.track) shufflePlayed.add(playback.track.id);
      const pool = (skipPlayed: boolean) =>
        queue
          .map((_, i) => i)
          .filter((i) => i !== queueIndex && (!skipPlayed || !shufflePlayed.has(queue[i].id)));
      let candidates = pool(true);
      if (!candidates.length && playback.repeatMode === "all") {
        shufflePlayed.clear();
        candidates = pool(false);
      }
      nextIdx = candidates.length
        ? candidates[Math.floor(Math.random() * candidates.length)]
        : queue.length; // cycle exhausted -> fall through to radio / stop
    }

    if (nextIdx < queue.length) {
      await get().playTrack(queue[nextIdx], queue);
      return;
    }
    if (playback.repeatMode === "all") {
      await get().playTrack(queue[0], queue);
      return;
    }

    if (settings.autoplayRadio && playback.track) {
      const myIntent = playIntentSeq;
      try {
        const mix = await api.fetchRadioMix(playback.track.id);
        // Abort if user already manually started another track or playlist while radio was fetching!
        if (myIntent !== playIntentSeq) return;
        const fresh = mix.filter((m) => !queue.some((q) => q.id === m.id));
        if (fresh.length) {
          await get().playTrack(fresh[0], [...queue, ...fresh], 0, {
            queueIndexHint: queue.length,
          });
          return;
        }
      } catch {
        // ignore
      }
    }

    set((s) => ({ playback: { ...s.playback, isPlaying: false } }));
  },

  prevTrack: async () => {
    const { queue, queueIndex } = get();
    if (useProgressStore.getState().currentTime > 4) {
      await get().seekTo(0);
      return;
    }
    if (!queue.length) return;
    const prevIdx = queueIndex > 0 ? queueIndex - 1 : queue.length - 1;
    await get().playTrack(queue[prevIdx], queue);
  },

  seekTo: async (sec) => {
    useProgressStore.getState().setTick({ currentTime: sec });
    await api.seekTo(sec);
  },

  setVolume: async (vol) => {
    const clamped = Math.max(0, Math.min(100, Math.round(vol)));
    set((s) => ({
      playback: { ...s.playback, volume: clamped, muted: clamped === 0 },
    }));
    await api.setVolume(clamped);
  },

  toggleMute: async () => {
    const muted = !get().playback.muted;
    set((s) => ({ playback: { ...s.playback, muted } }));
    await api.setMuted(muted);
  },

  toggleShuffle: () => {
    const shuffle = !get().playback.shuffle;
    shufflePlayed.clear();
    set((s) => ({ playback: { ...s.playback, shuffle } }));
    void api.syncUiMetadata({ shuffle });
  },

  cycleRepeat: () => {
    const cur = get().playback.repeatMode;
    const next = cur === "off" ? "all" : cur === "all" ? "one" : "off";
    set((s) => ({ playback: { ...s.playback, repeatMode: next } }));
    void api.syncUiMetadata({ repeatMode: next });
  },

  setPlaybackRate: async (rate) => {
    set((s) => ({
      playback: { ...s.playback, playbackRate: rate },
      settings: { ...s.settings, playbackRate: rate },
    }));
    await api.setPlaybackRate(rate);
  },

  addToQueue: (track, playNext = false) => {
    const { queue, queueIndex, settings } = get();
    const old = queue.findIndex((t) => t.id === track.id);
    // The current track stays where it is (moving it would desync queueIndex).
    if (old >= 0 && old === queueIndex) return;
    const copy = queue.filter((t) => t.id !== track.id);
    // Removing an earlier copy shifts the current track one slot left.
    const idx = old >= 0 && old < queueIndex ? queueIndex - 1 : queueIndex;
    if (playNext) copy.splice(Math.min(idx + 1, copy.length), 0, track);
    else copy.push(track);
    set({ queue: copy, queueIndex: idx });
    void api.saveSession(copy, idx);
    get().pushToast(
      playNext
        ? settings.language === "en"
          ? `Playing next: ${track.title}`
          : `Следующим: ${track.title}`
        : settings.language === "en"
          ? `Added to queue: ${track.title}`
          : `В очереди: ${track.title}`
    );
  },

  removeFromQueue: (index) => {
    const { queue, queueIndex } = get();
    if (index < 0 || index >= queue.length) return;
    const nextQueue = queue.filter((_, i) => i !== index);
    const nextIdx =
      index < queueIndex
        ? Math.max(0, queueIndex - 1)
        : Math.min(queueIndex, Math.max(0, nextQueue.length - 1));
    set({ queue: nextQueue, queueIndex: nextIdx });
    void api.saveSession(nextQueue, nextIdx);
  },

  reorderQueue: (fromIndex, toIndex) => {
    const { queue, queueIndex } = get();
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= queue.length ||
      toIndex >= queue.length
    ) {
      return;
    }
    const nextQueue = [...queue];
    const [moved] = nextQueue.splice(fromIndex, 1);
    nextQueue.splice(toIndex, 0, moved);

    let nextIdx = queueIndex;
    if (queueIndex === fromIndex) nextIdx = toIndex;
    else if (fromIndex < queueIndex && toIndex >= queueIndex) nextIdx -= 1;
    else if (fromIndex > queueIndex && toIndex <= queueIndex) nextIdx += 1;

    set({ queue: nextQueue, queueIndex: nextIdx });
    void api.saveSession(nextQueue, nextIdx);
  },

  clearQueue: () => {
    const current = get().playback.track;
    const nextQueue = current ? [current] : [];
    set({ queue: nextQueue, queueIndex: 0 });
    void api.saveSession(nextQueue, 0);
  },

  startRadioFromTrack: async (track) => {
    get().pushToast(
      get().settings.language === "en"
        ? `Building radio mix for ${track.title}...`
        : `Собираю радио-микс для «${track.title}»...`,
      "accent"
    );
    try {
      const mix = await api.fetchRadioMix(track.id);
      const list = mix.length ? [track, ...mix.filter((t) => t.id !== track.id)] : [track];
      await get().playTrack(track, list);
      set({ queueOpen: true });
    } catch (err) {
      get().pushToast(String(err), "error");
    }
  },

  setQueueOpen: (open) => set((s) => ({ queueOpen: open, eqOpen: open ? false : s.eqOpen })),
  setEqOpen: (open) => set((s) => ({ eqOpen: open, queueOpen: open ? false : s.queueOpen })),
  setKaraokeOpen: (open) => set({ karaokeOpen: open }),
  setFocusMode: (on) => (on ? (get().setTab("now-playing"), set({ focusMode: true })) : set({ focusMode: false })),
  // Phones: Google blocks sign-in inside apps, so there is no sign-in window to open.
  setAuthModalOpen: (open) => set({ authModalOpen: open && !isMobile }),

  updateEqualizer: async (nextEq) => {
    // UI updates instantly; the IPC (Web Audio update + settings write + broadcast to every
    // window) is coalesced to one call per ~50 ms while a fader is being dragged.
    set((s) => ({
      settings: { ...s.settings, equalizer: nextEq },
    }));
    pendingEq = nextEq;
    if (eqFlushTimer !== null) return;
    eqFlushTimer = window.setTimeout(() => {
      eqFlushTimer = null;
      const eq = pendingEq;
      pendingEq = null;
      if (eq) void api.setEqualizer(eq);
    }, 50);
  },

  toggleFavorite: async (track) => {
    let lib: LibraryData;
    try {
      lib = await api.toggleFavorite(track);
    } catch (err) {
      get().pushToast(errorText(err), "error");
      return;
    }
    const isFav = lib.favorites.some((f) => f.id === track.id);
    set((s) => ({
      library: lib,
      playback: s.playback.track?.id === track.id ? { ...s.playback, isFavorite: isFav } : s.playback,
    }));
    get().pushToast(
      isFav
        ? get().settings.language === "en"
          ? `Saved to Favorites`
          : `Добавлено в избранное`
        : get().settings.language === "en"
          ? `Removed from Favorites`
          : `Удалено из избранного`,
      isFav ? "accent" : "default"
    );
  },

  createPlaylist: async (name, description = "") => {
    if (!name.trim()) return false;
    try {
      const lib = await api.createPlaylist(name.trim(), description.trim());
      set({ library: lib });
    } catch (err) {
      get().pushToast(errorText(err), "error");
      return false;
    }
    get().pushToast(
      get().settings.language === "en" ? `Playlist "${name}" created` : `Плейлист «${name}» создан`,
      "accent"
    );
    return true;
  },

  addToPlaylist: async (playlistId, track) => {
    let lib: LibraryData;
    try {
      lib = await api.addToPlaylist(playlistId, track);
    } catch (err) {
      get().pushToast(errorText(err), "error");
      return;
    }
    set({ library: lib });
    const pl = lib.playlists.find((p) => p.id === playlistId);
    get().pushToast(
      get().settings.language === "en"
        ? `Added to ${pl?.name || "playlist"}`
        : `Добавлено в «${pl?.name || "плейлист"}»`,
      "accent"
    );
  },

  removeFromPlaylist: async (playlistId, trackId) => {
    try {
      set({ library: await api.removeFromPlaylist(playlistId, trackId) });
    } catch (err) {
      get().pushToast(errorText(err), "error");
    }
  },

  deletePlaylist: async (playlistId) => {
    try {
      set({ library: await api.deletePlaylist(playlistId) });
    } catch (err) {
      get().pushToast(errorText(err), "error");
    }
  },

  clearHistory: async () => {
    try {
      set({ library: await api.clearHistory() });
    } catch (err) {
      get().pushToast(errorText(err), "error");
    }
  },

  syncYtmPlaylists: async () => {
    try {
      const playlists = await api.syncYtmPlaylists();
      set((s) => ({ library: { ...s.library, playlists } }));
      get().pushToast(
        get().settings.language === "en"
          ? "YouTube Music playlists synced"
          : "Плейлисты YouTube Music синхронизированы",
        "accent"
      );
    } catch (err) {
      get().pushToast(String(err), "error");
    }
  },

  changeSettings: (edit) => settingsQueue.change(edit),
  settingsSaved: () => settingsQueue.settled(),

  toggleIsland: async () => {
    const visible = await api.toggleIsland();
    set((s) => ({
      settings: { ...s.settings, island: { ...s.settings.island, enabled: visible } },
    }));
  },

  openGoogleLogin: async (route = "ytm-first") => {
    await api.openGoogleLogin(route);
  },

  logoutGoogle: async () => {
    const pb = await api.logoutGoogle();
    set({ playback: pb });
    get().pushToast(
      get().settings.language === "en" ? "Signed out of Google" : "Вы вышли из аккаунта Google"
    );
  },

  importGoogleCookies: async (raw) => {
    const ok = await api.importGoogleCookies(raw);
    if (ok) {
      get().pushToast(
        get().settings.language === "en"
          ? "Google session imported!"
          : "Сессия Google успешно импортирована!",
        "accent"
      );
      void get().loadHome("all");
      void get().syncYtmPlaylists();
    } else {
      get().pushToast(
        get().settings.language === "en"
          ? "Could not find SAPISID cookie in pasted header"
          : "Не найдены ключи SAPISID в переданных cookies",
        "error"
      );
    }
    return ok;
  },

  checkUpdates: async (quiet = false) => {
    const known = get().updateInfo?.latestVersion;
    try {
      const info = await api.checkUpdates();
      set({ updateInfo: info });
      if (info.hasUpdate && !(quiet && known === info.latestVersion)) {
        useAlerts.getState().show({
          id: "update",
          kind: "update",
          who: "",
          title: `Vanish Sound ${info.latestVersion}`,
          body: "Вышла новая версия",
        });
      }
    } catch (err) {
      if (!quiet) get().pushToast(String(err), "error");
    }
  },

  installUpdate: async () => {
    if (get().updateProgress !== null) return;
    set({ updateProgress: 0 });
    try {
      await api.installUpdate();
      // Windows restarts here; on Android the system installer takes over.
    } catch (err) {
      get().pushToast(String(err), "error");
    }
    set({ updateProgress: null });
  },

  setSleepTimer: (mode) => {
    if (mode === null) {
      set({ sleepTimerEndMs: null, sleepAtTrackEnd: false });
      return;
    }
    if (mode === "end") {
      set({ sleepTimerEndMs: null, sleepAtTrackEnd: true });
      get().pushToast(
        get().settings.language === "en"
          ? "Stops after current track"
          : "Остановится в конце трека",
        "accent"
      );
      return;
    }
    set({ sleepTimerEndMs: Date.now() + mode * 60_000, sleepAtTrackEnd: false });
    get().pushToast(
      get().settings.language === "en"
        ? `Sleep timer: ${mode} min`
        : `Таймер сна: ${mode} мин`,
      "accent"
    );
  },

  toggleOriginal: async (track) => {
    const isEn = get().settings.language === "en";
    const say = get().pushToast;
    const auto = get().settings.uncensored !== false;
    if (knownOriginal(track.id, auto)) {
      chooseOriginal(track.id, null);
      say(isEn ? "Back to the regular version" : "Вернул обычную версию");
    } else {
      say(isEn ? "Looking for the uncensored version..." : "Ищу версию без цензуры...", "accent");
      try {
        const found = await api.findOriginal(track);
        if (!found) {
          say(isEn ? "No uncensored version found" : "Версия без цензуры не нашлась", "error");
          return;
        }
        chooseOriginal(track.id, found.id);
        say(isEn ? `Found: ${found.title}` : `Нашёл: ${found.title}`);
      } catch (err) {
        say(String(err), "error");
        return;
      }
    }
    // Playing now: go on from the same second in the other version.
    if (get().playback.track?.id === track.id && get().playback.isPlaying) {
      void api.playTrack(track, useProgressStore.getState().currentTime, true);
    }
  },

  openContextMenu: (x, y, track) => set({ contextMenu: { x, y, track } }),
  closeContextMenu: () => set({ contextMenu: null }),

  pushToast: (text, tone = "default") => {
    const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, tone }] }));
    window.setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 3000);
  },

  applyExternalPlayback: (pb) => {
    useProgressStore.getState().setTick({
      currentTime: pb.currentTime,
      duration: pb.duration,
      isPlaying: pb.isPlaying,
      isBuffering: pb.isBuffering,
      spectrum: pb.spectrum,
    });
    const prev = get();
    const synced = prev.lyrics?.synced || [];
    const activeIdx = findActiveLyricIndex(synced, pb.currentTime);
    const activeText = activeIdx >= 0 ? synced[activeIdx]?.text || null : pb.currentLyric || null;

    if (activeIdx !== prev.activeLyricIndex && activeText) {
      void api.syncUiMetadata({ currentLyric: activeText });
    }

    set({
      // The accent is decided here; the player only passes it on and may still have the old one.
      playback: { ...pb, currentLyric: activeText, accentRgb: accentOf(prev.settings) },
      activeLyricIndex: activeIdx,
    });

    if (pb.track && pb.track.id !== lastLyricsTrackId) {
      void fetchTrackSideEffects(pb.track, get, set);
    }
  },
  };
});

type StoreGet = () => AppStoreState;
type StoreSet = (
  partial: Partial<AppStoreState> | ((s: AppStoreState) => Partial<AppStoreState>)
) => void;

async function runBootstrap(get: StoreGet, set: StoreSet): Promise<void> {
  if (get().initialized) return;
  const [settings, library, playback] = await Promise.all([
    api.getSettings(),
    api.getLibrary(),
    api.getPlaybackState(),
  ]);

  const restoredQueue = library.lastSession.queue?.length
    ? library.lastSession.queue
    : playback.track
      ? [playback.track]
      : [];
  const restoredIdx = Math.min(
    library.lastSession.queueIndex || 0,
    Math.max(0, restoredQueue.length - 1)
  );

  set({
    initialized: true,
    settings,
    library,
    playback,
    queue: restoredQueue,
    queueIndex: restoredIdx,
  });
  useProgressStore.getState().setTick({
    currentTime: playback.currentTime,
    duration: playback.duration,
    isPlaying: playback.isPlaying,
    isBuffering: playback.isBuffering,
    spectrum: playback.spectrum,
  });

  showSettings(set, settings);

  if (playback.track) {
    void fetchTrackSideEffects(playback.track, get, set);
  }

  void get().loadHome("all");

  // Beta installations never download stable installers or APKs.

  api.listenEvent<PlaybackState>("playback-state", (pb) => {
    get().applyExternalPlayback(pb);
  });

  // High-frequency progress ticks ONLY update lightweight useProgressStore (0 full-app re-renders!)
  api.listenEvent<PlaybackTick>("playback-tick", (tick) => {
    useProgressStore.getState().setTick(tick);
    const st = get();
    const synced = st.lyrics?.synced || [];
    if (synced.length > 0) {
      const idx = findActiveLyricIndex(synced, tick.currentTime);
      if (idx !== st.activeLyricIndex) {
        const line = idx >= 0 ? synced[idx]?.text || null : null;
        set({ activeLyricIndex: idx });
        if (line) void api.syncUiMetadata({ currentLyric: line });
      }
    }
  });

  api.listenEvent<AppSettings>("settings-updated", (nextSettings) => {
    showSettings(set, settingsQueue.withUnsaved(nextSettings));
  });

  api.listenEvent<LibraryData>("library-updated", (lib) => {
    set({ library: lib });
  });

  api.listenEvent<{ loggedIn: boolean; accountName: string | null }>("auth-changed", (info) => {
    if (info.loggedIn) {
      set({ authModalOpen: false });
      get().pushToast(
        get().settings.language === "en"
          ? `Signed in as ${info.accountName || "Google"}`
          : `Вход выполнен: ${info.accountName || "Google"}`,
        "accent"
      );
      void get().loadHome("all");
      void get().syncYtmPlaylists();
    }
  });

  api.listenEvent<number>("update-progress", (share) => {
    if (get().updateProgress !== null) set({ updateProgress: share });
  });
  api.listenEvent<string>("update-error", (error) => {
    if (error) get().pushToast(error, "error");
  });

  api.listenEvent<string | undefined>("track-ended", (id) => {
    if (id && id !== get().playback.track?.id) return;
    // Guard against stale track-ended events arriving right after user manually starts a new track/playlist
    if (!id && Date.now() - lastPlayStartedAt < 2000) return;
    if (trackEndGuard?.() && !get().sleepAtTrackEnd) return;
    if (get().sleepAtTrackEnd) {
      set({ sleepAtTrackEnd: false });
      // The track already ended, so togglePlay() would flip the (already false) state and resume.
      pausePlayback(set);
      get().pushToast(
        get().settings.language === "en"
          ? "Sleep timer stopped playback"
          : "Таймер сна остановил воспроизведение",
        "accent"
      );
      return;
    }
    void get().nextTrack();
  });

  api.listenEvent<string>("tray-action", (action) => {
    if (action === "play_pause") void get().togglePlay();
    if (action === "next") void get().nextTrack();
    if (action === "prev") void get().prevTrack();
  });

  api.listenEvent<string>("hotkey-action", (action) => {
    if (action === "play_pause") void get().togglePlay();
    if (action === "next_track") void get().nextTrack();
    if (action === "prev_track") void get().prevTrack();
    if (action === "volume_up") void get().setVolume(get().playback.volume + 6);
    if (action === "volume_down") void get().setVolume(get().playback.volume - 6);
  });

  api.listenEvent<string>("island-command", (action) => {
    if (action === "play_pause") void get().togglePlay();
    if (action === "next") void get().nextTrack();
    if (action === "prev") void get().prevTrack();
    if (action === "toggle_favorite") {
      const tr = get().playback.track;
      if (tr) void get().toggleFavorite(tr);
    }
    if (action === "open_lyrics") get().setTab("lyrics");
  });

  // Browser preview ticker (only outside Electron)
  if (!isElectronEnv() && !previewTicker) {
    previewTicker = window.setInterval(() => {
      const st = get();
      if (!st.playback.isPlaying || !st.playback.track) return;
      const nextTime = st.playback.currentTime + 0.4 * st.playback.playbackRate;
      const dur = st.playback.duration || st.playback.track.durationSec || 210;
      if (nextTime >= dur) {
        void st.nextTrack();
        return;
      }
      const t = Date.now() * 0.004;
      const spectrum = [0, 1, 2, 3, 4].map((i) =>
        Math.max(0.18, Math.min(0.96, 0.52 + 0.32 * Math.sin(t + i * 1.15)))
      );
      st.applyExternalPlayback({
        ...st.playback,
        currentTime: nextTime,
        duration: dur,
        spectrum,
      });
    }, 400);
  }

  // The place in the song: every half minute, on pause and when the window hides.
  const keepPlace = (atOnce = false) => {
    const track = get().playback.track;
    if (track) api.savePosition(track.id, useProgressStore.getState().currentTime, atOnce);
  };
  window.setInterval(() => useProgressStore.getState().isPlaying && keepPlace(), 30_000);
  useProgressStore.subscribe((s, was) => {
    // A moment later: on a track change the new track itself arrives just after this.
    if (was.isPlaying && !s.isPlaying) window.setTimeout(keepPlace, 0);
  });
  document.addEventListener("visibilitychange", () => document.hidden && keepPlace(true));

  // Game mode. Asked only while another window is in front and this one is still visible.
  if (!isMobile) {
    const look = async () => {
      const away = () => get().settings.gameMode !== false && !document.hidden && !document.hasFocus();
      // Asked again after the answer: the user may have come back meanwhile.
      const on = away() && (await api.gameRunning().catch(() => false)) && away();
      if (on !== get().gaming) set({ gaming: on });
    };
    window.setInterval(() => void look(), 4000);
    window.addEventListener("focus", () => get().gaming && set({ gaming: false }));
  }

  window.setInterval(() => {
    const end = get().sleepTimerEndMs;
    if (end && Date.now() >= end) {
      set({ sleepTimerEndMs: null });
      if (useProgressStore.getState().isPlaying) pausePlayback(set);
      get().pushToast(
        get().settings.language === "en" ? "Sleep timer finished" : "Таймер сна завершён",
        "accent"
      );
    }
  }, 1000);
}

/** Explicit pause (never a toggle): used by the sleep timer. */
function pausePlayback(set: StoreSet) {
  set((s) => ({ playback: { ...s.playback, isPlaying: false, isBuffering: false } }));
  useProgressStore.getState().setTick({ isPlaying: false, isBuffering: false });
  void api.togglePlay(false);
}

async function fetchTrackSideEffects(
  track: Track,
  get: () => AppStoreState,
  set: (partial: Partial<AppStoreState> | ((s: AppStoreState) => Partial<AppStoreState>)) => void
) {
  // Accent colour and lyrics load in parallel; each result is dropped when the user already
  // moved on to another track (a fast skip used to paint the old cover's colour).
  const stillCurrent = () => get().playback.track?.id === track.id;

  const accent = async () => {
    if (track.id === lastAccentTrackId) return;
    lastAccentTrackId = track.id;
    const rgb = await extractDominantRgb(track.thumbnail, track.id);
    if (!stillCurrent()) return;
    coverRgb = rgb;
    showSettings(set, get().settings);
  };

  const lyrics = async () => {
    if (track.id === lastLyricsTrackId) return;
    lastLyricsTrackId = track.id;
    // Drop the previous song's lyrics right away: before, the old synced lines kept being
    // matched against the new track's timestamps (wrong lines in Lyrics view & Dynamic Island).
    set((s) => ({
      lyrics: null,
      lyricsLoading: true,
      activeLyricIndex: -1,
      playback: { ...s.playback, currentLyric: null },
    }));
    try {
      const res = await api.fetchLyrics(track);
      if (stillCurrent()) {
        const idx = findActiveLyricIndex(res.synced, get().playback.currentTime);
        const line = idx >= 0 ? res.synced[idx]?.text || null : null;
        set((s) => ({
          lyrics: res,
          lyricsLoading: false,
          activeLyricIndex: idx,
          playback: { ...s.playback, currentLyric: line },
        }));
        if (line) void api.syncUiMetadata({ currentLyric: line });
      }
    } catch {
      // Only the current track's request may clear the spinner of the current track.
      if (stillCurrent()) set({ lyrics: null, lyricsLoading: false });
    }
  };

  await Promise.all([accent().catch(() => {}), lyrics()]);
}
