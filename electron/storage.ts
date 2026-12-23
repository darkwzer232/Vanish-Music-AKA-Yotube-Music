import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { AppSettings, CustomPlaylist, LastSession, LibraryData, Track } from "./types";

const MAX_HISTORY = 100;
const MAX_SEARCH_HISTORY = 12;

export const DEFAULT_DISCORD_CLIENT_ID = "1177081335727267940";
const LEGACY_PLACEHOLDER_IDS = new Set(["1313919287123456789", ""]);

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "obsidian-glass",
  fontFamily: "Manrope",
  accentMode: "dynamic",
  accentColor: "#a78bfa",
  language: "ru",
  discordRpc: true,
  discordClientId: DEFAULT_DISCORD_CLIENT_ID,
  minimizeToTray: true,
  memorySaver: true,
  autoCheckUpdates: true,
  githubRepo: "darkwzer232/Vanish-Music-AKA-Youtube-Music",
  autoplayRadio: true,
  normalizeVolume: true,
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
    playPause: "CommandOrControl+Alt+Space",
    nextTrack: "CommandOrControl+Alt+Right",
    prevTrack: "CommandOrControl+Alt+Left",
    toggleIsland: "CommandOrControl+Alt+I",
    volumeUp: "CommandOrControl+Alt+Up",
    volumeDown: "CommandOrControl+Alt+Down",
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

export const DEFAULT_LIBRARY: LibraryData = {
  favorites: [],
  playlists: [],
  history: [],
  lastSession: {
    track: null,
    positionSec: 0,
    volume: 75,
    queue: [],
    queueIndex: 0,
  },
  searchHistory: [],
};

export function getDataDir(): string {
  const dir = path.join(app.getPath("appData"), "vanish-sound");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function settingsFile(): string {
  return path.join(getDataDir(), "settings.json");
}

function libraryFile(): string {
  return path.join(getDataDir(), "library.json");
}

export function loadSettings(): AppSettings {
  let merged: AppSettings = structuredClone(DEFAULT_SETTINGS);
  try {
    const raw = fs.readFileSync(settingsFile(), "utf8");
    const parsed = JSON.parse(raw);
    merged = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      island: { ...DEFAULT_SETTINGS.island, ...(parsed.island || {}) },
      hotkeys: { ...DEFAULT_SETTINGS.hotkeys, ...(parsed.hotkeys || {}) },
      equalizer: {
        ...DEFAULT_SETTINGS.equalizer,
        ...(parsed.equalizer || {}),
        bands:
          Array.isArray(parsed.equalizer?.bands) && parsed.equalizer.bands.length === 10
            ? parsed.equalizer.bands
            : [...DEFAULT_SETTINGS.equalizer.bands],
      },
    };
    // Auto-migrate broken placeholder Discord Client ID to verified working YouTube Music App ID
    if (LEGACY_PLACEHOLDER_IDS.has((merged.discordClientId || "").trim())) {
      merged.discordClientId = DEFAULT_DISCORD_CLIENT_ID;
      try {
        saveSettings(merged);
      } catch {
        // ignore write failure during load
      }
    }
  } catch {
    // use defaults
  }

  // Optional external config.json support (next to executable or in %APPDATA%\vanish-sound)
  const candidates = [
    path.join(getDataDir(), "config.json"),
    path.join(path.dirname(process.execPath), "config.json"),
  ];
  for (const cfgPath of candidates) {
    try {
      if (fs.existsSync(cfgPath)) {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
        if (typeof cfg.discordClientId === "string" && cfg.discordClientId.trim()) {
          merged.discordClientId = cfg.discordClientId.trim();
        }
        if (typeof cfg.githubRepo === "string" && cfg.githubRepo.trim() && !merged.githubRepo) {
          merged.githubRepo = cfg.githubRepo.trim();
        }
      }
    } catch {
      // ignore malformed external config
    }
  }

  return merged;
}

// Crash-safe write: write a temp file, then rename over the target (atomic on NTFS/ext4).
// A plain writeFileSync interrupted by a crash/power loss left a truncated JSON, and the
// loader then silently fell back to defaults = the user's whole library was lost.
function writeFileAtomic(file: string, data: string): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data, "utf8");
  try {
    fs.renameSync(tmp, file);
  } catch {
    // Windows: rename can fail if an AV scanner holds the target open; fall back to direct write
    fs.writeFileSync(file, data, "utf8");
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
  }
}

export function saveSettings(settings: AppSettings): void {
  if (settingsTimer) clearTimeout(settingsTimer);
  settingsTimer = null;
  pendingSettings = null;
  writeFileAtomic(settingsFile(), JSON.stringify(settings, null, 2));
}

let pendingSettings: AppSettings | null = null;
let settingsTimer: NodeJS.Timeout | null = null;

/** Debounced settings write for slider-driven changes (EQ faders, playback rate). */
export function scheduleSaveSettings(settings: AppSettings, delayMs = 800): void {
  pendingSettings = settings;
  if (settingsTimer) clearTimeout(settingsTimer);
  settingsTimer = setTimeout(() => {
    const target = pendingSettings;
    settingsTimer = null;
    pendingSettings = null;
    if (!target) return;
    try {
      saveSettings(target);
    } catch {
      // ignore
    }
  }, delayMs);
}

export function flushSettings(): void {
  if (pendingSettings) {
    try {
      saveSettings(pendingSettings);
    } catch {
      // ignore
    }
  }
}

export function loadLibrary(): LibraryData {
  const file = libraryFile();
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return structuredClone(DEFAULT_LIBRARY); // first run
  }
  try {
    const parsed = JSON.parse(raw);
    const defaults = structuredClone(DEFAULT_LIBRARY); // never share default arrays by reference
    return {
      ...defaults,
      ...parsed,
      lastSession: { ...defaults.lastSession, ...(parsed.lastSession || {}) },
    };
  } catch {
    // Corrupted file: keep a copy instead of overwriting it with an empty library on next save
    try {
      fs.copyFileSync(file, `${file}.corrupt-${Date.now()}.bak`);
    } catch {
      // ignore
    }
    return structuredClone(DEFAULT_LIBRARY);
  }
}

export function saveLibrary(lib: LibraryData): void {
  cancelScheduledLibrarySave();
  // Compact JSON: library.json is machine-read only; pretty-printing doubled its size & write time
  writeFileAtomic(libraryFile(), JSON.stringify(lib));
}

// Debounced save for high-frequency mutations (volume drag, queue edits, session position).
// Previously every volume slider pixel did a synchronous full library write on the main thread.
let pendingLibrary: LibraryData | null = null;
let libraryTimer: NodeJS.Timeout | null = null;

function cancelScheduledLibrarySave(): void {
  if (libraryTimer) clearTimeout(libraryTimer);
  libraryTimer = null;
  pendingLibrary = null;
}

export function scheduleSaveLibrary(lib: LibraryData, delayMs = 1500): void {
  pendingLibrary = lib;
  if (libraryTimer) clearTimeout(libraryTimer);
  libraryTimer = setTimeout(() => {
    const target = pendingLibrary;
    libraryTimer = null;
    pendingLibrary = null;
    if (!target) return;
    try {
      saveLibrary(target);
    } catch {
      // non-fatal; next mutation retries
    }
  }, delayMs);
}

export function flushLibrary(): void {
  const target = pendingLibrary;
  if (!target) return;
  try {
    saveLibrary(target);
  } catch {
    // ignore
  }
}

export function nowUnix(): number {
  return Math.floor(Date.now() / 1000);
}

export function toggleFavorite(lib: LibraryData, track: Track): boolean {
  const idx = lib.favorites.findIndex((t) => t.id === track.id);
  if (idx >= 0) {
    lib.favorites.splice(idx, 1);
    return false;
  }
  lib.favorites.unshift(track);
  return true;
}

export function pushHistory(lib: LibraryData, track: Track): void {
  lib.history = lib.history.filter((e) => e.track.id !== track.id);
  lib.history.unshift({ track, playedAt: nowUnix() });
  if (lib.history.length > MAX_HISTORY) {
    lib.history.length = MAX_HISTORY;
  }
}

export function pushSearchHistory(lib: LibraryData, query: string): void {
  const q = query.trim();
  if (!q) return;
  lib.searchHistory = lib.searchHistory.filter((x) => x.toLowerCase() !== q.toLowerCase());
  lib.searchHistory.unshift(q);
  if (lib.searchHistory.length > MAX_SEARCH_HISTORY) {
    lib.searchHistory.length = MAX_SEARCH_HISTORY;
  }
}

export function createPlaylist(
  lib: LibraryData,
  name: string,
  description: string
): CustomPlaylist {
  const pl: CustomPlaylist = {
    id: `pl_${crypto.randomBytes(6).toString("hex")}`,
    name,
    description,
    cover: null,
    tracks: [],
    isYtmSynced: false,
    browseId: null,
    createdAt: nowUnix(),
  };
  lib.playlists.unshift(pl);
  return pl;
}

export function addTrackToPlaylist(lib: LibraryData, playlistId: string, track: Track): void {
  const pl = lib.playlists.find((p) => p.id === playlistId);
  if (!pl) return;
  if (!pl.tracks.some((t) => t.id === track.id)) {
    if (!pl.cover && track.thumbnail) pl.cover = track.thumbnail;
    pl.tracks.push(track);
  }
}

export function removeTrackFromPlaylist(
  lib: LibraryData,
  playlistId: string,
  trackId: string
): void {
  const pl = lib.playlists.find((p) => p.id === playlistId);
  if (!pl) return;
  pl.tracks = pl.tracks.filter((t) => t.id !== trackId);
}

export function deletePlaylist(lib: LibraryData, playlistId: string): void {
  lib.playlists = lib.playlists.filter((p) => p.id !== playlistId || p.isYtmSynced);
}

export function updateLastSession(lib: LibraryData, session: LastSession): void {
  lib.lastSession = session;
}
