/**
 * `window.vanish` for the Tauri app (Windows / Android).
 *
 * The UI talks to one API (`window.vanish`), whatever runs it: the Electron preload, this file,
 * or the browser-preview mock in bridge.ts. This file maps it onto Tauri commands and events.
 *
 * Real so far (docs/tauri-android-plan.md): settings, library, window controls, links, and the
 * player (src-tauri/src/ytm), YouTube Music catalogue (src-tauri/src/innertube). The rest answers with empty, safe values until their
 * phase ports them, so the UI runs without errors in the meantime.
 *
 * Do not import values from ./bridge here: bridge.ts decides "Electron-like or preview" when it
 * loads, and must load after window.vanish is set. Types only.
 */
import { isMobile } from "./platform";
import { knownOriginal, lookUp, videoFor } from "./originals";
import { invoke } from "@tauri-apps/api/core";
import { emit, emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AppSettings, CustomPlaylist, LibraryData, PlaybackState, SyncStatus, Track } from "../types/music";
import type { ImportedCollection, ImportSaveRequest } from "../types/import";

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
  accentRgb: [255, 138, 76],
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

/** The number of the copy each document was loaded or synced as. Sent with every save: the store
 *  merges a save made from a copy that sync has replaced meanwhile, instead of writing it over. */
const revs: Record<string, number> = {};
const page = Date.now();
let saves = 0;
const saveDoc = (name: string, value: unknown) =>
  invoke("store_set", { name, value, rev: revs[name] ?? 0, order: [page, ++saves] });

async function loadDoc<T>(name: string): Promise<Partial<T>> {
  const { value, rev } = await invoke<{ value: Partial<T> | null; rev: number }>("store_get", { name });
  revs[name] = Math.max(revs[name] ?? 0, rev);
  return value || {};
}

let library: LibraryData | null = null;
const libraryListeners = new Set<(lib: LibraryData) => void>();

async function loadLibrary(): Promise<LibraryData> {
  if (!library) {
    const stored = await loadDoc<LibraryData>("library");
    // Sync may have delivered a newer one while this was on its way.
    library ??= { ...structuredClone(EMPTY_LIBRARY), ...stored };
  }
  return library;
}

/** The main window owns the library file; other windows (the island) only read their copy. */
const isMainWindow = () => getCurrentWindow().label === "main";

// Every write sends the whole library over IPC, so frequent, low-value changes (last session,
// search history, volume, play history) are coalesced into one trailing write.
const LAZY_SAVE_MS = 1000;
let lazySaveTimer: number | null = null;

function writeLibraryNow(lib: LibraryData): Promise<unknown> {
  if (lazySaveTimer !== null) {
    window.clearTimeout(lazySaveTimer);
    lazySaveTimer = null;
  }
  return saveDoc("library", lib);
}

function scheduleLibrarySave() {
  if (lazySaveTimer !== null) return;
  lazySaveTimer = window.setTimeout(() => {
    lazySaveTimer = null;
    if (library) void saveDoc("library", library).catch(() => {});
  }, LAZY_SAVE_MS);
}

/** Write a pending lazy save before the app goes to the background (Android may kill it there). */
function flushLibrarySave() {
  if (lazySaveTimer !== null && library) void writeLibraryNow(library).catch(() => {});
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushLibrarySave();
  });
  window.addEventListener("pagehide", flushLibrarySave);
}

interface ChangeOptions {
  /** Coalesce the disk write (~1 s trailing) instead of writing right away. */
  lazy?: boolean;
  /** Tell library listeners; skip for changes no screen shows (last session, volume). */
  broadcast?: boolean;
}

async function changeLibrary(
  mutate: (lib: LibraryData) => void,
  { lazy = false, broadcast = true }: ChangeOptions = {}
): Promise<LibraryData> {
  const lib = await loadLibrary();
  if (!isMainWindow()) return structuredClone(lib);
  mutate(lib);
  if (lazy) scheduleLibrarySave();
  else await writeLibraryNow(lib);
  // Not `lib`: a sync that arrived during the save has put a newer library in its place.
  if (!broadcast) return library ?? lib;
  const copy = structuredClone(library ?? lib);
  libraryListeners.forEach((fn) => fn(copy));
  return copy;
}

const now = () => Math.floor(Date.now() / 1000);

function newPlaylist(name: string, description: string): CustomPlaylist {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
  return { id: `pl_${id}`, name, description, cover: null, tracks: [], isYtmSynced: false, browseId: null, createdAt: now() };
}

// ───────────── player (Rust engine + hidden YouTube Music window) ─────────────

let settingsCache: AppSettings | null = null;

async function readSettings(): Promise<AppSettings> {
  if (!settingsCache) {
    const { DEFAULT_SETTINGS } = await import("./bridge");
    const stored = await loadDoc<AppSettings>("settings");
    settingsCache ??= { ...structuredClone(DEFAULT_SETTINGS), ...stored };
  }
  return settingsCache;
}

let playerReady: Promise<PlaybackState> | null = null;

/** First use starts the player with the last session's track, paused. */
function initPlayer(): Promise<PlaybackState> {
  if (!playerReady) {
    playerReady = (async () => {
      if (isMainWindow()) {
        // Continue from the newest session across devices: the first sync may replace it.
        await invoke("sync_ready").catch(() => {});
        if (lazySaveTimer !== null && library) await writeLibraryNow(library).catch(() => {});
        library = null;
      }
      const [lib, s] = await Promise.all([loadLibrary(), readSettings()]);
      const last = lib.lastSession;
      if (isMainWindow()) {
        void invoke("island_apply", { config: s.island }).catch(() => {});
        void applyDesktop(s);
      }
      return invoke<PlaybackState>("player_init", {
        track: last.track ?? null,
        videoId: last.track ? knownOriginal(last.track.id, s.uncensored !== false) : null,
        positionSec: last.positionSec || 0,
        volume: last.volume || 75,
        rate: s.playbackRate || 1,
        normalize: Boolean(s.normalizeVolume),
        equalizer: s.equalizer,
        language: s.language,
      });
    })();
    playerReady.catch(() => (playerReady = null));
  }
  return playerReady;
}

/** The explicit release of a song that has a clean one (originals.ts). */
const findExplicit = async (track: Track) =>
  invoke<Track | null>("yt_explicit", { language: (await readSettings()).language, track });
let playSeq = 0;
/** A song whose version is still being looked up: a pause or seek meanwhile is meant for it. */
let starting: { autoplay: boolean; startSec: number } | null = null;

async function playerCall(cmd: string, args?: Record<string, unknown>): Promise<void> {
  await initPlayer();
  await invoke(cmd, args);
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

// ───────────── import helpers ─────────────

/** Rust errors come back as rejected invokes; the import screen expects { ok:false, error }. */
async function result<T>(p: Promise<T>): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    return { ok: true, data: await p };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const MAX_IMPORT_FILE = 20 * 1024 * 1024;

/** Files chosen in the webview's own picker, parsed by Rust. An empty list when cancelled. */
function pickImportFiles(): Promise<ImportedCollection[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = ".json,.csv,.txt,.m3u,.m3u8,.tsv";
    input.addEventListener("cancel", () => resolve([]));
    input.addEventListener("change", async () => {
      try {
        const out: ImportedCollection[] = [];
        for (const file of Array.from(input.files || [])) {
          if (file.size > MAX_IMPORT_FILE) throw new Error(`${file.name}: файл больше 20 МБ`);
          const cols = await invoke<ImportedCollection[]>("import_load_text", { text: await file.text(), name: file.name }).catch(() => []);
          out.push(...cols);
        }
        if (input.files?.length && !out.length) throw new Error("В выбранных файлах не нашлось песен");
        resolve(out);
      } catch (err) {
        reject(err);
      }
    });
    input.click();
  });
}

function uniquePlaylistName(lib: LibraryData, base: string): string {
  const name = (base || "Импорт").trim().slice(0, 100);
  const taken = new Set(lib.playlists.map((p) => p.name));
  if (!taken.has(name)) return name;
  for (let i = 2; i < 1000; i++) if (!taken.has(`${name} (${i})`)) return `${name} (${i})`;
  return `${name} ${Date.now()}`;
}

/** Port of the "import-save" handler of electron/importIpc.ts. */
async function saveImport(req: ImportSaveRequest) {
  let added = 0;
  const createdPlaylists: string[] = [];
  const library = await changeLibrary((lib) => {
    for (const item of req.items || []) {
      const tracks = (item.tracks || []).filter((t) => t && typeof t.id === "string" && t.id);
      if (!tracks.length) continue;
      if (item.kind === "likes" && req.likesToFavorites) {
        const have = new Set(lib.favorites.map((t) => t.id));
        // Keep the source order at the top of Favorites
        const fresh = tracks.filter((t) => !have.has(t.id));
        lib.favorites.unshift(...fresh);
        added += fresh.length;
      } else {
        const pl = newPlaylist(uniquePlaylistName(lib, item.name), "Импортировано в Vanish Sound");
        for (const t of tracks) {
          if (pl.tracks.some((x) => x.id === t.id)) continue;
          if (!pl.cover && t.thumbnail) pl.cover = t.thumbnail;
          pl.tracks.push(t);
        }
        lib.playlists.unshift(pl);
        added += pl.tracks.length;
        createdPlaylists.push(pl.id);
      }
    }
  });
  return { added, createdPlaylists, library };
}

/** Hotkeys, tray, "close to tray" and Discord status (src-tauri/src/desktop.rs; Windows only). */
const NO_DISCORD = { connected: false, username: null, error: null };
type DiscordStatus = typeof NO_DISCORD | { connected: boolean; username: string | null; error: string | null };

function applyDesktop(s: AppSettings): Promise<void> {
  const options = {
    hotkeys: s.hotkeys,
    minimizeToTray: s.minimizeToTray,
    language: s.language,
    discordRpc: Boolean(s.discordRpc),
    discordClientId: s.discordClientId || "",
  };
  return invoke<void>("desktop_apply", { options }).catch(() => {});
}

export function createTauriVanish(): VanishApi {
  const api = createApi();
  // The island hotkey and the tray's island item: the main window toggles and saves the setting.
  if (isMainWindow()) {
    void listen("island-toggle-request", () => void api.toggleIsland());
    void listen<string>("media-button", ({ payload: m }) => {
      if (!starting) return;
      if (m.startsWith("seek:")) starting.startSec = Number(m.slice(5)) || 0;
      else starting.autoplay = m === "play";
    });
    void listen<{ kind: string; data: unknown; rev: number }>("sync-apply", ({ payload: p }) => void applySynced(p.kind, p.data, p.rev));
  }
  return api;
}

/** Another device's changes, merged and already saved by src-tauri/src/sync: show them. */
async function applySynced(kind: string, data: unknown, rev: number) {
  // First, so that the number and the copy below change together.
  const { DEFAULT_SETTINGS } = await import("./bridge");
  if (rev < (revs[kind] ?? 0)) return; // a newer copy is already shown
  // Changes still waiting for the lazy save go first, under the old number.
  if (kind === "library") flushLibrarySave();
  revs[kind] = rev;
  if (kind === "library") {
    library = { ...structuredClone(EMPTY_LIBRARY), ...(data as Partial<LibraryData>) };
    const copy = structuredClone(library);
    libraryListeners.forEach((fn) => fn(copy));
  } else if (kind === "settings") {
    const s: AppSettings = { ...structuredClone(DEFAULT_SETTINGS), ...(data as Partial<AppSettings>) };
    settingsCache = s;
    await invoke("player_set_options", { normalize: Boolean(s.normalizeVolume), language: s.language }).catch(() => {});
    await invoke("player_set_eq", { equalizer: s.equalizer }).catch(() => {});
    await invoke("player_set_rate", { rate: s.playbackRate || 1 }).catch(() => {});
    await applyDesktop(s);
    void emit("settings-updated", s);
  }
}

function createApi(): VanishApi {
  const win = getCurrentWindow();
  return {
    getSettings: async () => structuredClone(await readSettings()),
    async saveSettings(settings) {
      const before = settingsCache;
      const mine = structuredClone(settings);
      settingsCache = mine;
      try {
        await saveDoc("settings", settings);
      } catch (e) {
        if (settingsCache === mine) settingsCache = before;
        throw e;
      }
      // Sync may have merged another device's change into it meanwhile.
      settings = structuredClone(settingsCache ?? mine);
      await invoke("player_set_options", { normalize: Boolean(settings.normalizeVolume), language: settings.language });
      // Phones have no Dynamic Island, hotkeys or tray: those calls fail there and would
      // stop the theme and font from being applied.
      if (!isMobile) {
        await invoke("island_apply", { config: settings.island });
        await applyDesktop(settings);
        void emitTo("island", "settings-updated", settings);
      }
      return settings;
    },
    getLibrary: async () => structuredClone(await loadLibrary()),
    getPlaybackState: async () => {
      try {
        await initPlayer();
        return await invoke<PlaybackState>("player_state");
      } catch {
        return structuredClone(IDLE_PLAYBACK);
      }
    },

    // YouTube Music catalogue (src-tauri/src/innertube)
    fetchHomeFeed: async (params) => invoke("yt_home", { language: (await readSettings()).language, params: params ?? null }),
    async searchMusic(query) {
      const q = query.trim();
      if (q) {
        // The store updates its own copy of the history (runSearch), so no broadcast here.
        void changeLibrary(
          (l) => {
            l.searchHistory = [q, ...l.searchHistory.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, MAX_SEARCH_HISTORY);
          },
          { lazy: true, broadcast: false }
        );
      }
      return invoke("yt_search", { language: (await readSettings()).language, query });
    },
    fetchCollection: async (browseId, kind) =>
      invoke("yt_collection", { language: (await readSettings()).language, browseId, kind }),
    fetchRadioMix: async (videoId) => invoke("yt_radio", { language: (await readSettings()).language, videoId }),
    async syncYtmPlaylists() {
      const synced = await invoke<CustomPlaylist[]>("yt_synced_playlists", { language: (await readSettings()).language });
      const lib = await changeLibrary((l) => {
        l.playlists = [...l.playlists.filter((p) => !p.isYtmSynced), ...synced];
      });
      return lib.playlists;
    },

    findOriginal: async (track) => invoke("yt_original", { language: (await readSettings()).language, track }),
    async playTrack(track, startSec = 0, autoplay = true) {
      const seq = ++playSeq;
      const start = { autoplay, startSec };
      starting = start;
      // History is shown in the Library, so it is broadcast; the disk write is coalesced with
      // the saveSession() that follows every track change.
      try {
        const lib = await changeLibrary(
          (l) => {
            l.history = l.history.filter((e) => e.track.id !== track.id);
            l.history.unshift({ track, playedAt: now() });
            if (l.history.length > MAX_HISTORY) l.history.length = MAX_HISTORY;
            l.lastSession = { ...l.lastSession, track, positionSec: startSec };
          },
          { lazy: true }
        );
        const isFavorite = lib.favorites.some((f) => f.id === track.id);
        const videoId = await videoFor(track, (await readSettings()).uncensored !== false, findExplicit);
        await initPlayer();
        if (seq !== playSeq) return; // another song was started while this one was looked up
        starting = null; // from here on the player has it, and commands arrive in order
        await invoke("player_play_track", { track, videoId, startSec: start.startSec, autoplay: start.autoplay, isFavorite });
      } finally {
        if (starting === start) starting = null;
      }
    },
    async togglePlay(wantPlaying) {
      const next = starting;
      if (!next) return playerCall("player_toggle", { wantPlaying: wantPlaying ?? null });
      next.autoplay = wantPlaying ?? !next.autoplay;
      await initPlayer();
      // Play is for the song on its way: the one before must not come back for a moment.
      if (!next.autoplay) await invoke("player_toggle", { wantPlaying: false });
    },
    async seekTo(seconds) {
      if (starting) starting.startSec = seconds;
      else await playerCall("player_seek", { seconds });
    },
    getLevels: () => invoke<number[] | null>("player_levels"),
    gameRunning: () => invoke<boolean>("game_running"),
    systemBars: (light) => invoke("system_bars", { light }),
    async savePosition(trackId, sec, atOnce) {
      if (!isMainWindow()) return;
      await changeLibrary(
        (l) => {
          if (l.lastSession.track?.id === trackId) l.lastSession = { ...l.lastSession, positionSec: Math.floor(sec) };
        },
        // Hidden, the app may be ended at any moment: no waiting then.
        { lazy: !atOnce, broadcast: false }
      );
    },
    async setVolume(volume) {
      // Applied live; saved lazily (a slider drag sends dozens of these).
      await playerCall("player_set_volume", { volume });
      // The island window may not write the store (its capability has no store_set): it only
      // applies the live volume; the main window saves it.
      if (!isMainWindow()) return;
      void changeLibrary((l) => void (l.lastSession = { ...l.lastSession, volume: Math.round(volume) }), {
        lazy: true,
        broadcast: false,
      });
    },
    setMuted: (muted) => playerCall("player_set_muted", { muted }),
    async setPlaybackRate(rate) {
      await playerCall("player_set_rate", { rate });
      const s = await readSettings();
      settingsCache = { ...s, playbackRate: rate };
      await saveDoc("settings", settingsCache);
    },
    async setEqualizer(eq) {
      await playerCall("player_set_eq", { equalizer: eq });
      const s = await readSettings();
      settingsCache = { ...s, equalizer: eq };
      await saveDoc("settings", settingsCache);
      void emitTo("island", "settings-updated", settingsCache);
      return eq;
    },
    syncUiMetadata: (meta) => playerCall("player_sync_meta", { meta }),

    async saveSession(queue: Track[], queueIndex: number) {
      // Looked up ahead, so the next song starts without waiting.
      const next = queue[queueIndex + 1];
      if (next && isMainWindow()) {
        void readSettings().then((s) => (s.uncensored !== false ? lookUp(next, findExplicit) : null));
      }
      const pb = await invoke<PlaybackState>("player_state").catch(() => null);
      await changeLibrary(
        (lib) => {
          // The queue knows the track first: right after a track change the player still
          // reports the previous one, and other devices were shown a song behind.
          const track = queue[queueIndex] ?? pb?.track ?? lib.lastSession.track;
          const saved = lib.lastSession.track?.id === track?.id ? lib.lastSession.positionSec : 0;
          lib.lastSession = {
            track,
            positionSec: pb && pb.track?.id === track?.id ? pb.currentTime : saved,
            volume: pb?.volume ?? lib.lastSession.volume,
            queue,
            queueIndex,
          };
        },
        { lazy: true, broadcast: false }
      );
    },
    async toggleFavorite(track) {
      const lib = await changeLibrary((l) => {
        const i = l.favorites.findIndex((t) => t.id === track.id);
        if (i >= 0) l.favorites.splice(i, 1);
        else l.favorites.unshift(track);
      });
      const pb = await invoke<PlaybackState>("player_state").catch(() => null);
      if (pb?.track?.id === track.id) {
        void invoke("player_sync_meta", { meta: { isFavorite: lib.favorites.some((f) => f.id === track.id) } });
      }
      return lib;
    },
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

    fetchLyrics: (payload) => invoke("lyrics_fetch", { payload }),
    // Discord status (src-tauri/src/discord.rs, Windows only)
    getDiscordStatus: () => invoke<DiscordStatus>("discord_status").catch(() => NO_DISCORD),
    async reconnectDiscord() {
      await applyDesktop(await readSettings());
      return invoke<DiscordStatus>("discord_reconnect").catch(() => NO_DISCORD);
    },

    // Google sign-in happens in the player window itself (its cookies are the player's)
    openGoogleLogin: () => playerCall("player_open_login"),
    getDetectedBrowsers: async () => [],
    getExternalAuthProgress: async () => ({ active: false, browserName: null, status: "idle", message: null }),
    startExternalGoogleLogin: async () => ({ active: false, browserName: null, status: "idle", message: null }),
    cancelExternalGoogleLogin: async () => ({ active: false, browserName: null, status: "idle", message: null }),
    logoutGoogle: async () => { await initPlayer(); return invoke<PlaybackState>("player_logout"); },
    importGoogleCookies: async () => false,

    // Device sync through the user's Supabase project (src-tauri/src/sync)
    getSyncStatus: () => invoke<SyncStatus>("sync_status"),
    syncSignIn: () => invoke<SyncStatus>("sync_sign_in"),
    syncSignOut: () => invoke<SyncStatus>("sync_sign_out"),
    syncNow: () => invoke<SyncStatus>("sync_now"),

    installUpdate: () => invoke<void>("update_install"),
    checkUpdates: async () => invoke("check_updates"),
    openExternal: async (url) => {
      if (/^https?:\/\//i.test(url)) await openUrl(url);
    },

    // Import (src-tauri/src/import); the library itself is saved here, where it lives
    importAccountStatus: () => result(invoke("import_account_status")),
    importSpotifyRedirectUri: () => invoke<string>("import_spotify_redirect_uri"),
    importConnect: (service, clientId) => result(invoke("import_connect", { service, clientId: clientId ?? null })),
    importDisconnect: (service) => result(invoke("import_disconnect", { service })),
    importLoadLink: (url) => result(invoke("import_load_link", { url: String(url || "") })),
    importLoadAccount: (service) => result(invoke("import_load_account", { service })),
    importLoadText: (text, name) => result(invoke("import_load_text", { text: String(text || ""), name: name ?? null })),
    importPickFiles: () => result(pickImportFiles()),
    async importMatch(jobId, collections) {
      const { language } = await readSettings();
      return result(invoke("import_match", { jobId, collections, language }));
    },
    importCancel: (jobId) => invoke<boolean>("import_cancel", { jobId }),
    importSave: (req) => result(saveImport(req)),

    // Dynamic Island window (src-tauri/src/island.rs)
    async toggleIsland() {
      const visible = await invoke<boolean>("island_toggle");
      const s = await readSettings();
      settingsCache = { ...s, island: { ...s.island, enabled: visible } };
      await saveDoc("settings", settingsCache);
      void emit("settings-updated", settingsCache);
      return visible;
    },
    setIslandIgnoreMouse: (ignore) => void invoke("island_set_ignore", { ignore }).catch(() => {}),
    setIslandRect: (rect) => void invoke("island_set_rect", { rect }).catch(() => {}),
    setIslandHold: (hold) => void invoke("island_set_hold", { hold }).catch(() => {}),
    islandAction: (action) => invoke("island_action", { action }),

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
