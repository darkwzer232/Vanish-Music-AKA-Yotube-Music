/**
 * `window.vanish` for the Tauri app (Windows / Android).
 *
 * The UI talks to one API (`window.vanish`), whatever runs it: the Electron preload, this file,
 * or the browser-preview mock in bridge.ts. This file maps it onto Tauri commands and events.
 *
 * Phase 1 (docs/tauri-android-plan.md): settings, library, window controls and links are real.
 * Playback, search and the rest answer with empty, safe values until their phase ports them,
 * so the UI runs without errors in the meantime.
 *
 * Do not import values from ./bridge here: bridge.ts decides "Electron-like or preview" when it
 * loads, and must load after window.vanish is set. Types only.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AppSettings, CustomPlaylist, LibraryData, PlaybackState, Track } from "../types/music";

type VanishApi = NonNullable<Window["vanish"]>;

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const MAX_HISTORY = 200;
const MAX_SEARCH_HISTORY = 20;

const EMPTY_LIBRARY: LibraryData = {
  favorites: [],
  playlists: [],
  history: [],
  lastSession: { track: null, positionSec: 0, volume: 78, queue: [], queueIndex: 0 },
  searchHistory: [],
};

const IDLE_PLAYBACK: PlaybackState = {
  track: null,
  isPlaying: false,
  isBuffering: false,
  currentTime: 0,
  duration: 0,
  volume: 78,
  muted: false,
  shuffle: false,
  repeatMode: "off",
  playbackRate: 1,
  accentRgb: [167, 139, 250],
  currentLyric: null,
  loggedIn: false,
  accountName: null,
  accountAvatar: null,
  ytmReady: false,
  memorySaverActive: false,
  adBlockedCount: 0,
  isFavorite: false,
  spectrum: [0, 0, 0, 0, 0],
  toastText: null,
  toastSeq: 0,
};

// ───────────── library: kept in memory, saved by the Rust store ─────────────

let library: LibraryData | null = null;
const libraryListeners = new Set<(lib: LibraryData) => void>();

async function loadLibrary(): Promise<LibraryData> {
  if (!library) {
    const stored = (await invoke<Partial<LibraryData> | null>("store_get", { name: "library" })) || {};
    library = { ...structuredClone(EMPTY_LIBRARY), ...stored };
  }
  return library;
}

async function changeLibrary(mutate: (lib: LibraryData) => void): Promise<LibraryData> {
  const lib = await loadLibrary();
  mutate(lib);
  await invoke("store_set", { name: "library", value: lib });
  const copy = structuredClone(lib);
  libraryListeners.forEach((fn) => fn(copy));
  return copy;
}

const now = () => Math.floor(Date.now() / 1000);

function newPlaylist(name: string, description: string): CustomPlaylist {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
  return { id: `pl_${id}`, name, description, cover: null, tracks: [], isYtmSynced: false, browseId: null, createdAt: now() };
}

// ───────────── events ─────────────

function on(channel: string, listener: (payload: any) => void): () => void {
  if (channel === "library-updated") {
    libraryListeners.add(listener);
    return () => libraryListeners.delete(listener);
  }
  let unlisten: UnlistenFn | null = null;
  let cancelled = false;
  void listen(channel, (e) => listener(e.payload)).then((fn) => {
    if (cancelled) fn();
    else unlisten = fn;
  });
  return () => {
    cancelled = true;
    unlisten?.();
  };
}

// ───────────── the API ─────────────

const notYet = async () => {};

export function createTauriVanish(): VanishApi {
  const win = getCurrentWindow();
  return {
    async getSettings() {
      const { DEFAULT_SETTINGS } = await import("./bridge");
      const stored = await invoke<Partial<AppSettings> | null>("store_get", { name: "settings" });
      return { ...structuredClone(DEFAULT_SETTINGS), ...(stored || {}) };
    },
    async saveSettings(settings) {
      await invoke("store_set", { name: "settings", value: settings });
      return settings;
    },
    getLibrary: async () => structuredClone(await loadLibrary()),
    getPlaybackState: async () => structuredClone(IDLE_PLAYBACK),

    // Phase 2: YouTube Music from Rust
    fetchHomeFeed: async () => [],
    searchMusic: async (query) => ({ query, tracks: [], artists: [], albums: [], playlists: [] }),
    fetchCollection: async (browseId, kind) => ({ id: browseId, kind, title: "", subtitle: "", thumbnail: "", tracks: [], related: [] }),
    fetchRadioMix: async () => [],
    syncYtmPlaylists: async () => (await loadLibrary()).playlists,

    // Phase 1b: player WebView engine
    playTrack: notYet,
    togglePlay: notYet,
    seekTo: notYet,
    setVolume: notYet,
    setMuted: notYet,
    setPlaybackRate: notYet,
    setEqualizer: async (eq) => eq,
    syncUiMetadata: notYet,

    saveSession: (queue: Track[], queueIndex: number) =>
      changeLibrary((lib) => {
        lib.lastSession = { ...lib.lastSession, queue, queueIndex, track: queue[queueIndex] ?? lib.lastSession.track };
      }).then(() => undefined),
    toggleFavorite: (track) =>
      changeLibrary((lib) => {
        const i = lib.favorites.findIndex((t) => t.id === track.id);
        if (i >= 0) lib.favorites.splice(i, 1);
        else lib.favorites.unshift(track);
      }),
    createPlaylist: (name, description) => changeLibrary((lib) => void lib.playlists.unshift(newPlaylist(name, description))),
    addToPlaylist: (playlistId, track) =>
      changeLibrary((lib) => {
        const pl = lib.playlists.find((p) => p.id === playlistId);
        if (!pl || pl.tracks.some((t) => t.id === track.id)) return;
        if (!pl.cover && track.thumbnail) pl.cover = track.thumbnail;
        pl.tracks.push(track);
      }),
    removeFromPlaylist: (playlistId, trackId) =>
      changeLibrary((lib) => {
        const pl = lib.playlists.find((p) => p.id === playlistId);
        if (pl) pl.tracks = pl.tracks.filter((t) => t.id !== trackId);
      }),
    deletePlaylist: (playlistId) =>
      changeLibrary((lib) => {
        lib.playlists = lib.playlists.filter((p) => p.id !== playlistId || p.isYtmSynced);
      }),
    clearHistory: () => changeLibrary((lib) => void (lib.history = [])),

    fetchLyrics: async (payload) => ({ trackId: payload.trackId, synced: [], plain: null, source: "none", instrumental: false }),
    getDiscordStatus: async () => ({ connected: false, username: null, error: null }),
    reconnectDiscord: async () => ({ connected: false, username: null, error: null }),

    // Phase 1b: Google sign-in for the player WebView
    openGoogleLogin: notYet,
    getDetectedBrowsers: async () => [],
    getExternalAuthProgress: async () => ({ active: false, browserName: null, status: "idle", message: null }),
    startExternalGoogleLogin: async () => ({ active: false, browserName: null, status: "idle", message: null }),
    cancelExternalGoogleLogin: async () => ({ active: false, browserName: null, status: "idle", message: null }),
    logoutGoogle: async () => structuredClone(IDLE_PLAYBACK),
    importGoogleCookies: async () => false,

    checkUpdates: async () => {
      const { getVersion } = await import("@tauri-apps/api/app");
      const v = await getVersion();
      return { currentVersion: v, latestVersion: v, hasUpdate: false, releaseUrl: "", releaseNotes: "", publishedAt: null };
    },
    openExternal: async (url) => {
      if (/^https?:\/\//i.test(url)) await openUrl(url);
    },

    // Phase 2: import
    importAccountStatus: async () => ({ ok: true, data: { spotify: false, yandex: false, soundcloud: false } }),
    importSpotifyRedirectUri: async () => "",
    importConnect: async () => ({ ok: false, error: "Импорт появится в следующей версии Tauri-сборки" }),
    importDisconnect: async () => ({ ok: true, data: { spotify: false, yandex: false, soundcloud: false } }),
    importLoadLink: async () => ({ ok: false, error: "Импорт появится в следующей версии Tauri-сборки" }),
    importLoadAccount: async () => ({ ok: false, error: "Импорт появится в следующей версии Tauri-сборки" }),
    importLoadText: async () => ({ ok: false, error: "Импорт появится в следующей версии Tauri-сборки" }),
    importPickFiles: async () => ({ ok: false, error: "Импорт появится в следующей версии Tauri-сборки" }),
    importMatch: async () => ({ ok: false, error: "Импорт появится в следующей версии Tauri-сборки" }),
    importCancel: async () => true,
    importSave: async () => ({ ok: false, error: "Импорт появится в следующей версии Tauri-сборки" }),

    // Phase 2: Dynamic Island window
    toggleIsland: async () => false,
    setIslandIgnoreMouse: () => {},
    setIslandRect: () => {},
    setIslandHold: () => {},
    islandAction: notYet,

    minimizeWindow: () => void win.minimize(),
    toggleMaximizeWindow: () => void win.toggleMaximize(),
    closeWindow: () => void win.close(),
    on,
  };
}

/** Frameless window: drag by the same areas the CSS marks with -webkit-app-region: drag. */
export function installWindowDrag() {
  const win = getCurrentWindow();
  const region = (el: Element | null): string => {
    for (let n = el; n && n instanceof HTMLElement; n = n.parentElement) {
      if (n.closest("button, a, input, select, textarea, [role='button']") === n) return "no-drag";
      const v = getComputedStyle(n).getPropertyValue("-webkit-app-region").trim();
      if (v === "drag" || v === "no-drag") return v;
    }
    return "";
  };
  document.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || region(e.target as Element) !== "drag") return;
    if (e.detail === 2) void win.toggleMaximize();
    else void win.startDragging();
  });
}
