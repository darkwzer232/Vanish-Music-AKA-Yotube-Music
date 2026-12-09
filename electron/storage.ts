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
  githubRepo: "darkwzer232/Vanish-Music-AKA-Yotube-Music",
  autoplayRadio: true,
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

export function saveSettings(settings: AppSettings): void {
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2), "utf8");
}

export function loadLibrary(): LibraryData {
  try {
    const raw = fs.readFileSync(libraryFile(), "utf8");
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_LIBRARY,
      ...parsed,
      lastSession: { ...DEFAULT_LIBRARY.lastSession, ...(parsed.lastSession || {}) },
    };
  } catch {
    return structuredClone(DEFAULT_LIBRARY);
  }
}

export function saveLibrary(lib: LibraryData): void {
  fs.writeFileSync(libraryFile(), JSON.stringify(lib, null, 2), "utf8");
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
