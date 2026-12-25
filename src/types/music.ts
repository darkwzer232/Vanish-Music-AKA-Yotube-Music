export interface Track {
  id: string;
  title: string;
  artist: string;
  artistId?: string | null;
  album?: string | null;
  albumId?: string | null;
  year?: string | null;
  durationSec: number;
  thumbnail: string;
  explicit?: boolean;
}

export interface ShelfItem {
  id: string;
  itemType: "track" | "artist" | "album" | "playlist" | string;
  title: string;
  subtitle: string;
  thumbnail: string;
  track?: Track | null;
  browseId?: string | null;
  playlistId?: string | null;
}

export interface HomeShelf {
  id: string;
  title: string;
  subtitle?: string | null;
  layout: "compact-grid" | "square-row" | "playlist-row" | string;
  items: ShelfItem[];
}

export interface SearchResponse {
  query: string;
  tracks: Track[];
  artists: ShelfItem[];
  albums: ShelfItem[];
  playlists: ShelfItem[];
}

export interface CollectionDetail {
  id: string;
  kind: "artist" | "album" | "playlist" | string;
  title: string;
  subtitle: string;
  description?: string | null;
  thumbnail: string;
  tracks: Track[];
  related: ShelfItem[];
}

export interface CustomPlaylist {
  id: string;
  name: string;
  description: string;
  cover?: string | null;
  tracks: Track[];
  isYtmSynced: boolean;
  browseId?: string | null;
  createdAt: number;
}

export interface HistoryEntry {
  track: Track;
  playedAt: number;
}

export interface LastSession {
  track?: Track | null;
  positionSec: number;
  volume: number;
  queue: Track[];
  queueIndex: number;
}

export interface LibraryData {
  favorites: Track[];
  playlists: CustomPlaylist[];
  history: HistoryEntry[];
  lastSession: LastSession;
  searchHistory: string[];
}

export interface DynamicIslandConfig {
  enabled: boolean;
  position: "top-center" | "top-left" | "top-right" | "bottom-center" | string;
  offsetY: number;
  opacity: number;
  showLyrics: boolean;
  showVisualizer: boolean;
  autoExpandOnTrackChange: boolean;
  pinned: boolean;
}

export interface HotkeysConfig {
  playPause: string;
  nextTrack: string;
  prevTrack: string;
  toggleIsland: string;
  volumeUp: string;
  volumeDown: string;
}

export type ThemeId =
  | "obsidian-glass"
  | "midnight-black"
  | "emerald-classic"
  | "alabaster-light"
  | "liquid-glass"
  | "hi-fi"
  | "material"
  | "custom";

export interface EqualizerConfig {
  enabled: boolean;
  preset: string;
  preamp: number;
  bassBoost: number;
  limiter: boolean;
  bands: number[];
}

export interface AppSettings {
  theme: ThemeId | string;
  /** The user's own style, used when theme is "custom" (lib/themes.ts). */
  customTheme?: import("../lib/themes").CustomTheme;
  fontFamily: string;
  accentMode: "dynamic" | "custom" | string;
  accentColor: string;
  language: "ru" | "en" | string;
  discordRpc: boolean;
  discordClientId: string;
  minimizeToTray: boolean;
  memorySaver: boolean;
  /** Motion that follows the music: "auto" (as the system asks), "full",
   *  "calm" (no moving background) or "off". */
  motion?: string;
  /** Rest while a full-screen game is in front (Windows). On unless switched off. */
  gameMode?: boolean;
  autoCheckUpdates: boolean;
  githubRepo: string;
  /** Device sync (Tauri): the user's Supabase project URL and publishable key. */
  syncUrl?: string;
  syncKey?: string;
  autoplayRadio: boolean;
  normalizeVolume: boolean;
  /** Play the explicit version of a song that has a clean one. On unless false. */
  uncensored?: boolean;
  playbackRate: number;
  island: DynamicIslandConfig;
  hotkeys: HotkeysConfig;
  equalizer: EqualizerConfig;
}

export interface SyncStatus {
  configured: boolean;
  signedIn: boolean;
  email: string | null;
  busy: boolean;
  lastSync: number | null;
  error: string | null;
  /** Something playing on another device, to continue here. */
  remoteSession: {
    device: string;
    track: Track | null;
    positionSec: number;
    queue: Track[];
    queueIndex: number;
  } | null;
}

export interface PlaybackState {
  track?: Track | null;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeatMode: "off" | "all" | "one" | string;
  playbackRate: number;
  accentRgb: [number, number, number];
  currentLyric?: string | null;
  loggedIn: boolean;
  accountName?: string | null;
  accountAvatar?: string | null;
  ytmReady: boolean;
  memorySaverActive: boolean;
  adBlockedCount: number;
  isFavorite: boolean;
  spectrum: number[];
  toastText?: string | null;
  toastSeq: number;
}

export interface LyricLine {
  timeMs: number;
  text: string;
}

export interface LyricsResponse {
  trackId: string;
  synced: LyricLine[];
  plain?: string | null;
  source: string;
  instrumental: boolean;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  releaseNotes: string;
  publishedAt?: string | null;
}

export interface IslandHitbox {
  x: number;
  y: number;
  width: number;
  height: number;
  expanded: boolean;
}

export type NavTab =
  | "home"
  | "search"
  | "now-playing"
  | "lyrics"
  | "library"
  | "collection"
  | "settings"
  | "import"
  | "friends";

export interface ContextMenuState {
  x: number;
  y: number;
  track: Track;
}

export interface ToastItem {
  id: string;
  text: string;
  tone?: "default" | "accent" | "error";
}
