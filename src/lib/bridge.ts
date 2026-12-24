import type {
  AppSettings,
  CollectionDetail,
  CustomPlaylist,
  HomeShelf,
  LibraryData,
  LyricsResponse,
  PlaybackState,
  SearchResponse,
  SyncStatus,
  Track,
  UpdateInfo,
} from "../types/music";
import type {
  ImportAccountStatus,
  ImportedCollection,
  ImportJobResult,
  ImportResult,
  ImportSaveRequest,
} from "../types/import";

declare global {
  interface Window {
    vanish?: {
      getSettings: () => Promise<AppSettings>;
      saveSettings: (settings: AppSettings) => Promise<AppSettings>;
      getLibrary: () => Promise<LibraryData>;
      getPlaybackState: () => Promise<PlaybackState>;
      fetchHomeFeed: (params?: string) => Promise<HomeShelf[]>;
      searchMusic: (query: string) => Promise<SearchResponse>;
      fetchCollection: (browseId: string, kind: string) => Promise<CollectionDetail>;
      fetchRadioMix: (videoId: string) => Promise<Track[]>;
      /** The uncensored version of a song (explicit release or an old upload). */
      findOriginal?: (track: Track) => Promise<Track | null>;
      syncYtmPlaylists: () => Promise<CustomPlaylist[]>;
      playTrack: (track: Track, startSec?: number, autoplay?: boolean) => Promise<void>;
      togglePlay: (wantPlaying?: boolean) => Promise<void>;
      seekTo: (seconds: number) => Promise<void>;
      getLevels?: () => Promise<number[] | null>;
      savePosition?: (trackId: string, sec: number, atOnce: boolean) => Promise<void>;
      gameRunning?: () => Promise<boolean>;
      systemBars?: (light: boolean) => Promise<void>;
      setVolume: (volume: number) => Promise<void>;
      setMuted: (muted: boolean) => Promise<void>;
      setPlaybackRate: (rate: number) => Promise<void>;
      setEqualizer: (eq: import("../types/music").EqualizerConfig) => Promise<import("../types/music").EqualizerConfig>;
      syncUiMetadata: (meta: Record<string, unknown>) => Promise<void>;
      saveSession: (queue: Track[], queueIndex: number) => Promise<void>;
      toggleFavorite: (track: Track) => Promise<LibraryData>;
      createPlaylist: (name: string, description: string) => Promise<LibraryData>;
      addToPlaylist: (playlistId: string, track: Track) => Promise<LibraryData>;
      removeFromPlaylist: (playlistId: string, trackId: string) => Promise<LibraryData>;
      deletePlaylist: (playlistId: string) => Promise<LibraryData>;
      clearHistory: () => Promise<LibraryData>;
      fetchLyrics: (payload: {
        trackId: string;
        title: string;
        artist: string;
        album?: string | null;
        durationSec: number;
      }) => Promise<LyricsResponse>;
      getDiscordStatus: () => Promise<{ connected: boolean; username: string | null; error: string | null }>;
      reconnectDiscord: () => Promise<{ connected: boolean; username: string | null; error: string | null }>;
      /** Device sync; only the Tauri app has it. */
      getSyncStatus?: () => Promise<SyncStatus>;
      syncSignIn?: () => Promise<SyncStatus>;
      syncSignOut?: () => Promise<SyncStatus>;
      syncNow?: () => Promise<SyncStatus>;
      openGoogleLogin: (route?: "ytm-first" | "direct") => Promise<void>;
      getDetectedBrowsers: () => Promise<Array<{ id: string; name: string; exePath: string }>>;
      getExternalAuthProgress: () => Promise<{
        active: boolean;
        browserName: string | null;
        status: "idle" | "launching" | "waiting" | "importing" | "success" | "cancelled" | "error";
        message: string | null;
      }>;
      startExternalGoogleLogin: (browserId?: string) => Promise<{
        active: boolean;
        browserName: string | null;
        status: "idle" | "launching" | "waiting" | "importing" | "success" | "cancelled" | "error";
        message: string | null;
      }>;
      cancelExternalGoogleLogin: () => Promise<{
        active: boolean;
        browserName: string | null;
        status: "idle" | "launching" | "waiting" | "importing" | "success" | "cancelled" | "error";
        message: string | null;
      }>;
      logoutGoogle: () => Promise<PlaybackState>;
      importGoogleCookies: (raw: string) => Promise<boolean>;
      checkUpdates: () => Promise<UpdateInfo>;
      installUpdate?: () => Promise<void>;
      openExternal: (url: string) => Promise<void>;
      importAccountStatus: () => Promise<ImportResult<ImportAccountStatus>>;
      importSpotifyRedirectUri: () => Promise<string>;
      importConnect: (service: string, clientId?: string) => Promise<ImportResult<ImportAccountStatus>>;
      importDisconnect: (service: string) => Promise<ImportResult<ImportAccountStatus>>;
      importLoadLink: (url: string) => Promise<ImportResult<ImportedCollection[]>>;
      importLoadAccount: (service: string) => Promise<ImportResult<ImportedCollection[]>>;
      importLoadText: (text: string, name?: string) => Promise<ImportResult<ImportedCollection[]>>;
      importPickFiles: () => Promise<ImportResult<ImportedCollection[]>>;
      importMatch: (jobId: string, collections: ImportedCollection[]) => Promise<ImportResult<ImportJobResult>>;
      importCancel: (jobId: string) => Promise<boolean>;
      importSave: (req: ImportSaveRequest) => Promise<ImportResult<{ added: number; createdPlaylists: string[]; library: LibraryData }>>;
      toggleIsland: () => Promise<boolean>;
      setIslandIgnoreMouse: (ignore: boolean) => void;
      setIslandRect: (rect: { x: number; y: number; width: number; height: number }) => void;
      setIslandHold: (hold: boolean) => void;
      islandAction: (action: string) => Promise<void>;
      minimizeWindow: () => void;
      toggleMaximizeWindow: () => void;
      closeWindow: () => void;
      on: (channel: string, listener: (payload: any) => void) => () => void;
    };
  }
}

export function isElectronEnv(): boolean {
  return typeof window !== "undefined" && Boolean(window.vanish);
}

// ---------------- Preview Mock Data (only used in plain browser without Electron) ----------------

const PREVIEW_TRACKS: Track[] = [
  {
    id: "dQw4w9WgXcQ",
    title: "Midnight Telemetry",
    artist: "Kaito Waves",
    artistId: "UC_kaito",
    album: "Obsidian Nights",
    year: "2026",
    durationSec: 214,
    thumbnail: "https://images.unsplash.com/photo-1614613535308-eb5fbd3d2c17?w=500&q=80",
  },
  {
    id: "jfKfPfyJRdk",
    title: "Velvet Horizon",
    artist: "Nora Solis",
    artistId: "UC_nora",
    album: "Glass Drift",
    year: "2026",
    durationSec: 198,
    thumbnail: "https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=500&q=80",
  },
  {
    id: "5qap5aO4i9A",
    title: "Neon Rain Over Shinjuku",
    artist: "Sora & Vex",
    artistId: "UC_sora",
    album: "Afterglow Sessions",
    year: "2025",
    durationSec: 242,
    thumbnail: "https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=500&q=80",
  },
  {
    id: "rUxyKA_-grg",
    title: "Silent Pulse",
    artist: "Miroslav",
    artistId: "UC_miro",
    album: "Zero Static",
    year: "2026",
    durationSec: 186,
    thumbnail: "https://images.unsplash.com/photo-1493225457124-a3eb161ffa5f?w=500&q=80",
  },
  {
    id: "lTRiuFIWV54",
    title: "Эхо ночного города",
    artist: "Серебро и Неон",
    artistId: "UC_serebro",
    album: "Огни 2026",
    year: "2026",
    durationSec: 205,
    thumbnail: "https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=500&q=80",
  },
  {
    id: "DWcJFNfaw9c",
    title: "Chromatic Drift",
    artist: "Lumen District",
    artistId: "UC_lumen",
    album: "Refraction",
    year: "2025",
    durationSec: 229,
    thumbnail: "https://images.unsplash.com/photo-1459749411175-04bf5292ceea?w=500&q=80",
  },
  {
    id: "4xDzrJKXOOY",
    title: "Тихий космос",
    artist: "Перемотка · Live",
    artistId: "UC_peremotka",
    album: "Ночной эфир",
    year: "2026",
    durationSec: 193,
    thumbnail: "https://images.unsplash.com/photo-1508700115892-45ecd05ae2ad?w=500&q=80",
  },
  {
    id: "7NOSDKb0HlU",
    title: "Aurora Synthesis",
    artist: "Aether Nine",
    artistId: "UC_aether",
    album: "Subzero",
    year: "2026",
    durationSec: 251,
    thumbnail: "https://images.unsplash.com/photo-1518609878373-06d740f60d8b?w=500&q=80",
  },
];

const PREVIEW_SHELVES: HomeShelf[] = [
  {
    id: "shelf_mixes",
    title: "Быстрый выбор",
    subtitle: "Начать радио с любого трека",
    layout: "compact-grid",
    items: PREVIEW_TRACKS.map((t) => ({
      id: t.id,
      itemType: "track",
      title: t.title,
      subtitle: `${t.artist} · ${t.year}`,
      thumbnail: t.thumbnail,
      track: t,
    })),
  },
  {
    id: "shelf_again",
    title: "Послушать ещё раз",
    subtitle: null,
    layout: "square-row",
    items: PREVIEW_TRACKS.slice(0, 6).map((t) => ({
      id: `again_${t.id}`,
      itemType: "track",
      title: t.title,
      subtitle: t.artist,
      thumbnail: t.thumbnail,
      track: t,
    })),
  },
  {
    id: "shelf_playlists",
    title: "Плейлисты и подборки",
    subtitle: null,
    layout: "playlist-row",
    items: [
      {
        id: "RDCLAK5uy_night",
        itemType: "playlist",
        title: "Obsidian Focus",
        subtitle: "48 треков",
        thumbnail: PREVIEW_TRACKS[0].thumbnail,
        browseId: "RDCLAK5uy_night",
      },
      {
        id: "RDCLAK5uy_drive",
        itemType: "playlist",
        title: "Ночной драйв",
        subtitle: "Synthwave & Phonk",
        thumbnail: PREVIEW_TRACKS[2].thumbnail,
        browseId: "RDCLAK5uy_drive",
      },
      {
        id: "RDCLAK5uy_indie",
        itemType: "playlist",
        title: "Пост-панк и инди",
        subtitle: "YouTube Music",
        thumbnail: PREVIEW_TRACKS[4].thumbnail,
        browseId: "RDCLAK5uy_indie",
      },
      {
        id: "RDCLAK5uy_ambient",
        itemType: "playlist",
        title: "Ambient Coding",
        subtitle: "Deep Electronica",
        thumbnail: PREVIEW_TRACKS[7].thumbnail,
        browseId: "RDCLAK5uy_ambient",
      },
    ],
  },
];

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "obsidian-glass",
  fontFamily: "theme",
  accentMode: "dynamic",
  accentColor: "#ff8a4c",
  language: "ru",
  discordRpc: true,
  discordClientId: "1177081335727267940",
  minimizeToTray: true,
  memorySaver: true,
  motion: "full",
  gameMode: true,
  autoCheckUpdates: true,
  githubRepo: "darkwzer232/Vanish-Music-AKA-Youtube-Music",
  autoplayRadio: true,
  normalizeVolume: true,
  uncensored: true,
  playbackRate: 1.0,
  island: {
    enabled: true,
    position: "top-center",
    offsetY: 12,
    opacity: 0.92,
    showLyrics: true,
    showVisualizer: true,
    autoExpandOnTrackChange: true,
    pinned: false,
  },
  hotkeys: {
    playPause: "Ctrl+Alt+Space",
    nextTrack: "Ctrl+Alt+Right",
    prevTrack: "Ctrl+Alt+Left",
    toggleIsland: "Ctrl+Alt+I",
    volumeUp: "Ctrl+Alt+Up",
    volumeDown: "Ctrl+Alt+Down",
  },
  equalizer: {
    enabled: false,
    preset: "flat",
    preamp: 0,
    bassBoost: 0,
    limiter: true,
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
};

export const DEFAULT_PLAYBACK: PlaybackState = {
  track: isElectronEnv() ? null : PREVIEW_TRACKS[0],
  isPlaying: !isElectronEnv(),
  isBuffering: false,
  currentTime: isElectronEnv() ? 0 : 42,
  duration: isElectronEnv() ? 0 : 214,
  volume: 78,
  muted: false,
  shuffle: false,
  repeatMode: "off",
  playbackRate: 1.0,
  accentRgb: [255, 138, 76],
  currentLyric: isElectronEnv() ? null : "Сквозь ночное стекло сияет ритм города...",
  loggedIn: false,
  accountName: null,
  accountAvatar: null,
  ytmReady: !isElectronEnv(),
  memorySaverActive: false,
  adBlockedCount: isElectronEnv() ? 0 : 12,
  isFavorite: !isElectronEnv(),
  spectrum: [0.42, 0.78, 0.56, 0.88, 0.48],
  toastText: null,
  toastSeq: 0,
};

export const DEFAULT_LIBRARY: LibraryData = {
  favorites: isElectronEnv() ? [] : [PREVIEW_TRACKS[0], PREVIEW_TRACKS[4]],
  playlists: isElectronEnv()
    ? []
    : [
        {
          id: "pl_obsidian_demo",
          name: "Ночной фокус",
          description: "Любимые треки для работы",
          cover: PREVIEW_TRACKS[0].thumbnail,
          tracks: PREVIEW_TRACKS.slice(0, 4),
          isYtmSynced: false,
          createdAt: Math.floor(Date.now() / 1000) - 86400,
        },
        {
          id: "ytm_liked_demo",
          name: "YouTube Music Mix",
          description: "Синхронизированный плейлист",
          cover: PREVIEW_TRACKS[2].thumbnail,
          tracks: PREVIEW_TRACKS.slice(2, 6),
          isYtmSynced: true,
          browseId: "RDCLAK5uy_drive",
          createdAt: Math.floor(Date.now() / 1000) - 172800,
        },
      ],
  history: isElectronEnv()
    ? []
    : PREVIEW_TRACKS.slice(0, 5).map((track, i) => ({
        track,
        playedAt: Math.floor(Date.now() / 1000) - i * 420,
      })),
  lastSession: {
    track: isElectronEnv() ? null : PREVIEW_TRACKS[0],
    positionSec: isElectronEnv() ? 0 : 42,
    volume: 78,
    queue: isElectronEnv() ? [] : PREVIEW_TRACKS,
    queueIndex: 0,
  },
  searchHistory: isElectronEnv() ? [] : ["Synthwave", "Перемотка", "Ambient"],
};

let previewLib = structuredClone(DEFAULT_LIBRARY);
let previewSettings = structuredClone(DEFAULT_SETTINGS);

export const api = {
  async getSettings(): Promise<AppSettings> {
    if (!window.vanish) return structuredClone(previewSettings);
    return window.vanish.getSettings();
  },

  async saveSettings(settings: AppSettings): Promise<AppSettings> {
    if (!window.vanish) {
      previewSettings = structuredClone(settings);
      return settings;
    }
    return window.vanish.saveSettings(settings);
  },

  async getLibrary(): Promise<LibraryData> {
    if (!window.vanish) return structuredClone(previewLib);
    return window.vanish.getLibrary();
  },

  async getPlaybackState(): Promise<PlaybackState> {
    if (!window.vanish) return structuredClone(DEFAULT_PLAYBACK);
    return window.vanish.getPlaybackState();
  },

  async fetchHomeFeed(params?: string): Promise<HomeShelf[]> {
    if (!window.vanish) return PREVIEW_SHELVES;
    return window.vanish.fetchHomeFeed(params);
  },

  async searchMusic(query: string): Promise<SearchResponse> {
    if (!window.vanish) {
      const q = query.toLowerCase();
      const tracks = PREVIEW_TRACKS.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q)
      );
      return {
        query,
        tracks: tracks.length ? tracks : PREVIEW_TRACKS,
        artists: PREVIEW_TRACKS.slice(0, 3).map((t) => ({
          id: t.artistId || t.id,
          itemType: "artist",
          title: t.artist,
          subtitle: "Исполнитель",
          thumbnail: t.thumbnail,
          browseId: t.artistId || t.id,
        })),
        albums: PREVIEW_TRACKS.slice(0, 3).map((t) => ({
          id: `alb_${t.id}`,
          itemType: "album",
          title: t.album || t.title,
          subtitle: `${t.artist} · ${t.year}`,
          thumbnail: t.thumbnail,
          browseId: `alb_${t.id}`,
        })),
        playlists: PREVIEW_SHELVES[2].items,
      };
    }
    return window.vanish.searchMusic(query);
  },

  async fetchCollection(browseId: string, kind: string): Promise<CollectionDetail> {
    if (!window.vanish) {
      return {
        id: browseId,
        kind,
        title: "Obsidian Focus",
        subtitle: "YouTube Music · 8 треков",
        description: "Атмосферная коллекция для ночной работы.",
        thumbnail: PREVIEW_TRACKS[0].thumbnail,
        tracks: PREVIEW_TRACKS,
        related: PREVIEW_SHELVES[2].items,
      };
    }
    return window.vanish.fetchCollection(browseId, kind);
  },

  async fetchRadioMix(videoId: string): Promise<Track[]> {
    if (!window.vanish) return PREVIEW_TRACKS;
    return window.vanish.fetchRadioMix(videoId);
  },

  async findOriginal(track: Track): Promise<Track | null> {
    return (await window.vanish?.findOriginal?.(track)) ?? null;
  },

  async syncYtmPlaylists(): Promise<CustomPlaylist[]> {
    if (!window.vanish) return previewLib.playlists;
    return window.vanish.syncYtmPlaylists();
  },

  async playTrack(track: Track, startSec = 0, autoplay = true): Promise<void> {
    if (!window.vanish) return;
    return window.vanish.playTrack(track, startSec, autoplay);
  },

  async togglePlay(wantPlaying?: boolean): Promise<void> {
    if (!window.vanish) return;
    return window.vanish.togglePlay(wantPlaying);
  },

  async seekTo(seconds: number): Promise<void> {
    if (!window.vanish) return;
    return window.vanish.seekTo(seconds);
  },

  /** Keeps the place in the song across a restart, also without an account. */
  savePosition(trackId: string, sec: number, atOnce = false): void {
    void window.vanish?.savePosition?.(trackId, sec, atOnce);
  },
  /** A full-screen game or film is in front (Windows). */
  async gameRunning(): Promise<boolean> {
    return (await window.vanish?.gameRunning?.()) ?? false;
  },
  /** Android: dark icons in the system bars over a light theme, white ones over a dark one. */
  systemBars(light: boolean) {
    void window.vanish?.systemBars?.(light).catch(() => {});
  },
  /** Twelve live frequency levels (0-255), or null when nothing can be measured. */
  async getLevels(): Promise<number[] | null> {
    if (window.vanish) return (await window.vanish.getLevels?.()) ?? null;
    // Browser preview: a made-up beat at 118 bpm.
    const t = performance.now() / 1000;
    const beat = Math.exp(-((t * 118) / 60 % 1) * 4);
    const off = Math.exp(-(((t * 118) / 60 + 0.5) % 1) * 6);
    return Array.from({ length: 12 }, (_, i) => {
      const drum = i < 4 ? beat : i > 8 ? off : 0;
      return 70 + 105 * drum + 60 * Math.abs(Math.sin(t * (1.3 + i * 0.37) + i));
    });
  },

  async setVolume(volume: number): Promise<void> {
    if (!window.vanish) return;
    return window.vanish.setVolume(volume);
  },

  async setMuted(muted: boolean): Promise<void> {
    if (!window.vanish) return;
    return window.vanish.setMuted(muted);
  },

  async setPlaybackRate(rate: number): Promise<void> {
    if (!window.vanish) return;
    return window.vanish.setPlaybackRate(rate);
  },

  async setEqualizer(eq: AppSettings["equalizer"]): Promise<AppSettings["equalizer"]> {
    if (!window.vanish) {
      previewSettings.equalizer = structuredClone(eq);
      return eq;
    }
    return window.vanish.setEqualizer(eq);
  },

  async syncUiMetadata(meta: {
    accentRgb?: [number, number, number];
    currentLyric?: string | null;
    shuffle?: boolean;
    repeatMode?: string;
  }): Promise<void> {
    if (!window.vanish) return;
    return window.vanish.syncUiMetadata(meta);
  },

  async saveSession(queue: Track[], queueIndex: number): Promise<void> {
    if (!window.vanish) return;
    return window.vanish.saveSession(queue, queueIndex);
  },

  async toggleFavorite(track: Track): Promise<LibraryData> {
    if (!window.vanish) {
      const idx = previewLib.favorites.findIndex((f) => f.id === track.id);
      if (idx >= 0) previewLib.favorites.splice(idx, 1);
      else previewLib.favorites.unshift(track);
      return structuredClone(previewLib);
    }
    return window.vanish.toggleFavorite(track);
  },

  async createPlaylist(name: string, description: string): Promise<LibraryData> {
    if (!window.vanish) {
      previewLib.playlists.unshift({
        id: `pl_${Date.now()}`,
        name,
        description,
        cover: null,
        tracks: [],
        isYtmSynced: false,
        createdAt: Math.floor(Date.now() / 1000),
      });
      return structuredClone(previewLib);
    }
    return window.vanish.createPlaylist(name, description);
  },

  async addToPlaylist(playlistId: string, track: Track): Promise<LibraryData> {
    if (!window.vanish) {
      const pl = previewLib.playlists.find((p) => p.id === playlistId);
      if (pl && !pl.tracks.some((t) => t.id === track.id)) {
        if (!pl.cover) pl.cover = track.thumbnail;
        pl.tracks.push(track);
      }
      return structuredClone(previewLib);
    }
    return window.vanish.addToPlaylist(playlistId, track);
  },

  async removeFromPlaylist(playlistId: string, trackId: string): Promise<LibraryData> {
    if (!window.vanish) {
      const pl = previewLib.playlists.find((p) => p.id === playlistId);
      if (pl) pl.tracks = pl.tracks.filter((t) => t.id !== trackId);
      return structuredClone(previewLib);
    }
    return window.vanish.removeFromPlaylist(playlistId, trackId);
  },

  async deletePlaylist(playlistId: string): Promise<LibraryData> {
    if (!window.vanish) {
      previewLib.playlists = previewLib.playlists.filter((p) => p.id !== playlistId);
      return structuredClone(previewLib);
    }
    return window.vanish.deletePlaylist(playlistId);
  },

  async clearHistory(): Promise<LibraryData> {
    if (!window.vanish) {
      previewLib.history = [];
      return structuredClone(previewLib);
    }
    return window.vanish.clearHistory();
  },

  async fetchLyrics(track: Track): Promise<LyricsResponse> {
    if (!window.vanish) {
      return {
        trackId: track.id,
        source: "LRCLIB",
        instrumental: false,
        plain: null,
        synced: [
          { timeMs: 4000, text: "Огни растворяются в тёмном стекле" },
          { timeMs: 12000, text: "Частоты пульсируют мягко во мгле" },
          { timeMs: 22000, text: "Без лишнего шума, без пауз, без стен" },
          { timeMs: 32000, text: "Мы держим дыхание в такт перемен" },
          { timeMs: 40000, text: "Сквозь ночное стекло сияет ритм города" },
          { timeMs: 50000, text: "Эхо волн обнимает тишину проводов" },
          { timeMs: 62000, text: "Твоя музыка рядом — от края до края" },
          { timeMs: 74000, text: "И каждый аккорд загорается вновь" },
          { timeMs: 88000, text: "Ночной горизонт растворяет усталость" },
          { timeMs: 102000, text: "Остаётся лишь чистый, глубокий звук" },
        ],
      };
    }
    return window.vanish.fetchLyrics({
      trackId: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album || null,
      durationSec: track.durationSec || 0,
    });
  },

  async openGoogleLogin(route: "ytm-first" | "direct" = "ytm-first"): Promise<void> {
    if (!window.vanish) return;
    return window.vanish.openGoogleLogin(route);
  },

  async getDetectedBrowsers(): Promise<Array<{ id: string; name: string; exePath: string }>> {
    if (!window.vanish) {
      return [
        { id: "chrome", name: "Google Chrome", exePath: "chrome.exe" },
        { id: "edge", name: "Microsoft Edge", exePath: "msedge.exe" },
      ];
    }
    return window.vanish.getDetectedBrowsers();
  },

  async getExternalAuthProgress() {
    if (!window.vanish) {
      return { active: false, browserName: null, status: "idle" as const, message: null };
    }
    return window.vanish.getExternalAuthProgress();
  },

  async startExternalGoogleLogin(browserId?: string) {
    if (!window.vanish) {
      return { active: false, browserName: "Google Chrome", status: "error" as const, message: "Preview mode" };
    }
    return window.vanish.startExternalGoogleLogin(browserId);
  },

  async cancelExternalGoogleLogin() {
    if (!window.vanish) {
      return { active: false, browserName: null, status: "cancelled" as const, message: null };
    }
    return window.vanish.cancelExternalGoogleLogin();
  },

  async getDiscordStatus(): Promise<{ connected: boolean; username: string | null; error: string | null }> {
    if (!window.vanish) return { connected: false, username: null, error: null };
    return window.vanish.getDiscordStatus();
  },

  async reconnectDiscord(): Promise<{ connected: boolean; username: string | null; error: string | null }> {
    if (!window.vanish) return { connected: false, username: null, error: null };
    return window.vanish.reconnectDiscord();
  },

  /** null: this build has no device sync (Electron, browser preview). */
  async getSyncStatus(): Promise<SyncStatus | null> {
    return window.vanish?.getSyncStatus ? window.vanish.getSyncStatus() : null;
  },
  syncSignIn: () => window.vanish!.syncSignIn!(),
  syncSignOut: () => window.vanish!.syncSignOut!(),
  syncNow: () => window.vanish!.syncNow!(),

  async logoutGoogle(): Promise<PlaybackState> {
    if (!window.vanish) return structuredClone(DEFAULT_PLAYBACK);
    return window.vanish.logoutGoogle();
  },

  async importGoogleCookies(raw: string): Promise<boolean> {
    if (!window.vanish) return false;
    return window.vanish.importGoogleCookies(raw);
  },

  async installUpdate(): Promise<void> {
    if (!window.vanish?.installUpdate) throw new Error("Обновление работает только в приложении");
    return window.vanish.installUpdate();
  },

  async checkUpdates(): Promise<UpdateInfo> {
    if (!window.vanish) {
      return {
        currentVersion: "1.1.0",
        latestVersion: "1.1.0",
        hasUpdate: false,
        releaseUrl: "",
        releaseNotes: "",
      };
    }
    return window.vanish.checkUpdates();
  },

  async openExternal(url: string): Promise<void> {
    if (window.vanish) return window.vanish.openExternal(url);
    window.open(url, "_blank");
  },

  async toggleIsland(): Promise<boolean> {
    if (!window.vanish) {
      previewSettings.island.enabled = !previewSettings.island.enabled;
      return previewSettings.island.enabled;
    }
    return window.vanish.toggleIsland();
  },

  setIslandIgnoreMouse(ignore: boolean): void {
    window.vanish?.setIslandIgnoreMouse(ignore);
  },

  setIslandRect(rect: { x: number; y: number; width: number; height: number }): void {
    window.vanish?.setIslandRect(rect);
  },

  setIslandHold(hold: boolean): void {
    window.vanish?.setIslandHold(hold);
  },

  async islandAction(action: string): Promise<void> {
    if (!window.vanish) return;
    return window.vanish.islandAction(action);
  },

  listenEvent<T>(channel: string, cb: (payload: T) => void): () => void {
    if (!window.vanish) return () => {};
    return window.vanish.on(channel, cb);
  },

  windowControls: {
    minimize: () => window.vanish?.minimizeWindow(),
    toggleMaximize: () => window.vanish?.toggleMaximizeWindow(),
    close: () => window.vanish?.closeWindow(),
  },
};
