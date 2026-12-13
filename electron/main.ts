import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  shell,
  Tray,
} from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as storage from "./storage";
import { DiscordRpcManager } from "./discord";
import { LyricsService } from "./lyrics";
import { InnertubeService } from "./innertube";
import { buildCleanChromeUA, YtmChromiumEngine } from "./ytmEngine";
import { detectSystemBrowsers, ExternalBrowserAuthManager } from "./googleAuth";
import { DynamicIslandWindow } from "./island";
import { registerImportIpc } from "./importIpc";
import type { AppSettings, LibraryData, PlaybackState, Track, UpdateInfo } from "./types";

const isDev =
  !app.isPackaged &&
  Boolean(process.env.VITE_DEV_SERVER_URL || process.argv.includes("--dev"));
const devMode = process.env.VANISH_DEV === "1" || isDev;

// Pages of the app itself (main window + Dynamic Island). They hold the full "vanish" IPC API,
// so they must never navigate to, or open, anything else.
const APP_BASE = devMode
  ? "http://127.0.0.1:1420/"
  : pathToFileURL(path.join(__dirname, "..", "dist") + path.sep).href;
const isAppPage = (url: string) => url.startsWith(APP_BASE);

app.on("web-contents-created", (_ev, contents) => {
  contents.on("will-attach-webview", (e) => e.preventDefault());
  contents.on("will-navigate", (e, url) => {
    if (isAppPage(contents.getURL()) && !isAppPage(url)) {
      e.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    }
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isAppPage(contents.getURL())) {
      // Links in the UI open in the user's browser, never inside an app window
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    }
    // Third-party pages (YouTube Music engine, sign-in windows) may not spawn windows either
    return { action: "deny" };
  });
});

let mainWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

let settings: AppSettings;
let library: LibraryData;
let playback: PlaybackState;

let discord: DiscordRpcManager;
let lyricsService: LyricsService;
let ytmEngine: YtmChromiumEngine;
let externalAuth: ExternalBrowserAuthManager;
let innertube: InnertubeService;
let island: DynamicIslandWindow;
let adBroadcastTimer: NodeJS.Timeout | null = null;

function iconPath(name = "icon.png"): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "app.asar", "build", name);
  }
  return path.join(__dirname, "..", "build", name);
}

function broadcast(channel: string, payload: unknown) {
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.webContents.send(channel, payload);
  }
  island?.send(channel, payload);
}

// ── Taskbar thumbnail buttons (Windows): prev / play-pause / next under the taskbar preview ──
const thumbIcons = new Map<string, Electron.NativeImage>();
let thumbbarPlaying: boolean | null = null;

function thumbIcon(name: string) {
  let img = thumbIcons.get(name);
  if (!img) {
    img = nativeImage.createFromPath(iconPath(`thumb-${name}.png`)); // picks up thumb-<name>@2x.png on HiDPI
    thumbIcons.set(name, img);
  }
  return img;
}

function updateThumbarButtons(force = false) {
  if (process.platform !== "win32" || !mainWin || mainWin.isDestroyed()) return;
  const playing = Boolean(playback.isPlaying);
  if (!force && thumbbarPlaying === playing) return;
  thumbbarPlaying = playing;
  const en = settings.language === "en";
  const hasTrack = Boolean(playback.track);
  mainWin.setThumbarButtons([
    {
      tooltip: en ? "Previous" : "Предыдущий",
      icon: thumbIcon("prev"),
      flags: hasTrack ? [] : ["disabled"],
      click: () => broadcast("hotkey-action", "prev_track"),
    },
    {
      tooltip: playing ? (en ? "Pause" : "Пауза") : en ? "Play" : "Играть",
      icon: thumbIcon(playing ? "pause" : "play"),
      flags: hasTrack ? [] : ["disabled"],
      click: () => broadcast("hotkey-action", "play_pause"),
    },
    {
      tooltip: en ? "Next" : "Следующий",
      icon: thumbIcon("next"),
      flags: hasTrack ? [] : ["disabled"],
      click: () => broadcast("hotkey-action", "next_track"),
    },
  ]);
}

/** Hardware media keys / Windows media overlay, captured from the engine page's media session. */
function handleMediaAction(action: string) {
  if (action === "play" && playback.isPlaying) return;
  if (action === "pause" && !playback.isPlaying) return;
  if (action === "play" || action === "pause") broadcast("hotkey-action", "play_pause");
  else if (action === "next_track" || action === "prev_track") broadcast("hotkey-action", action);
}

function broadcastPlayback() {
  broadcast("playback-state", playback);
}

function createInitialPlayback(): PlaybackState {
  const last = library.lastSession;
  const vol = last.volume > 0 ? last.volume : 75;
  return {
    track: last.track || null,
    isPlaying: false,
    isBuffering: false,
    currentTime: last.positionSec || 0,
    duration: last.track?.durationSec || 0,
    volume: vol,
    muted: false,
    shuffle: false,
    repeatMode: "off",
    playbackRate: settings.playbackRate || 1.0,
    accentRgb: [167, 139, 250],
    currentLyric: null,
    loggedIn: false,
    accountName: null,
    accountAvatar: null,
    ytmReady: false,
    memorySaverActive: false,
    adBlockedCount: 0,
    isFavorite: Boolean(last.track && library.favorites.some((f) => f.id === last.track!.id)),
    spectrum: [0.18, 0.34, 0.26, 0.44, 0.24],
    toastText: null,
    toastSeq: 0,
  };
}

function createMainWindow() {
  mainWin = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 620,
    frame: false,
    backgroundColor: "#09090b",
    title: "Vanish Sound",
    icon: iconPath("icon.ico"),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWin.once("ready-to-show", () => {
    mainWin?.show();
    updateThumbarButtons(true);
  });
  // Windows drops thumbnail buttons when the window is hidden to tray and shown again
  mainWin.on("show", () => updateThumbarButtons(true));

  mainWin.on("close", (e) => {
    library.lastSession.track = playback.track || null;
    library.lastSession.positionSec = playback.currentTime;
    library.lastSession.volume = playback.volume;
    storage.saveLibrary(library);

    if (!isQuitting && settings.minimizeToTray) {
      e.preventDefault();
      mainWin?.hide();
      if (settings.memorySaver) {
        playback.memorySaverActive = true;
        ytmEngine.setMemorySaver(true);
        broadcastPlayback();
      }
    }
  });

  mainWin.on("closed", () => {
    mainWin = null;
    // Without tray mode the hidden YTM engine + island windows kept the process alive
    // (music kept playing with no UI and no way to stop it except Task Manager).
    if (!isQuitting) app.quit();
  });

  mainWin.on("focus", () => {
    if (playback.memorySaverActive) {
      playback.memorySaverActive = false;
      ytmEngine.setMemorySaver(false);
      broadcastPlayback();
    }
  });

  if (devMode) {
    void mainWin.loadURL("http://127.0.0.1:1420/");
  } else {
    void mainWin.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
}

function setupTray() {
  const img = nativeImage.createFromPath(iconPath("icon-32.png"));
  tray = new Tray(img.isEmpty() ? nativeImage.createFromPath(iconPath("icon.png")) : img);
  tray.setToolTip("Vanish Sound");
  rebuildTrayMenu();

  tray.on("click", () => {
    showMainWindow();
  });
}

function rebuildTrayMenu() {
  if (!tray) return;
  const isEn = settings.language === "en";
  const menu = Menu.buildFromTemplate([
    {
      label: isEn ? "Open Vanish Sound" : "Открыть Vanish Sound",
      click: () => showMainWindow(),
    },
    { type: "separator" },
    {
      label: isEn ? "Play / Pause" : "Воспроизвести / Пауза",
      click: () => broadcast("tray-action", "play_pause"),
    },
    {
      label: isEn ? "Previous Track" : "Предыдущий трек",
      click: () => broadcast("tray-action", "prev"),
    },
    {
      label: isEn ? "Next Track" : "Следующий трек",
      click: () => broadcast("tray-action", "next"),
    },
    {
      label: isEn ? "Toggle Dynamic Island" : "Показать / Скрыть Dynamic Island",
      click: () => toggleIslandVisibility(),
    },
    { type: "separator" },
    {
      label: isEn ? "Quit" : "Выход",
      click: () => {
        isQuitting = true;
        discord?.clear();
        discord?.disconnect();
        externalAuth?.destroy();
        island?.destroy();
        ytmEngine?.destroy();
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function showMainWindow() {
  if (!mainWin || mainWin.isDestroyed()) return;
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
}

function toggleIslandVisibility(): boolean {
  const visible = island.toggle();
  settings.island.enabled = visible;
  storage.saveSettings(settings);
  broadcast("settings-updated", settings);
  return visible;
}

function registerHotkeys() {
  globalShortcut.unregisterAll();
  const map: [string, string][] = [
    [settings.hotkeys.playPause, "play_pause"],
    [settings.hotkeys.nextTrack, "next_track"],
    [settings.hotkeys.prevTrack, "prev_track"],
    [settings.hotkeys.toggleIsland, "toggle_island"],
    [settings.hotkeys.volumeUp, "volume_up"],
    [settings.hotkeys.volumeDown, "volume_down"],
  ];

  for (const [rawAcc, action] of map) {
    const acc = rawAcc.trim().replace(/\bCtrl\b/gi, "CommandOrControl");
    if (!acc) continue;
    try {
      globalShortcut.register(acc, () => {
        if (action === "toggle_island") {
          toggleIslandVisibility();
        } else {
          broadcast("hotkey-action", action);
        }
      });
    } catch {
      // ignore invalid shortcut
    }
  }
}

async function refreshAuthAccount() {
  const info = await innertube.checkAuthStatus(settings.language);
  const wasLoggedIn = playback.loggedIn;
  playback.loggedIn = info.loggedIn;
  playback.accountName = info.accountName;
  playback.accountAvatar = info.accountAvatar;
  broadcastPlayback();

  if (info.loggedIn && !wasLoggedIn) {
    broadcast("auth-changed", info);
  }
}

async function checkGithubUpdates(): Promise<UpdateInfo> {
  const current = app.getVersion();
  const repo = (settings.githubRepo || "").trim().replace(/^\/+|\/+$/g, "");
  if (!repo || !repo.includes("/")) {
    return {
      currentVersion: current,
      latestVersion: current,
      hasUpdate: false,
      releaseUrl: "",
      releaseNotes: "GitHub repository is not configured yet.",
      publishedAt: null,
    };
  }

  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { "User-Agent": "VanishSound-Updater/1.1" },
  });
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
  const rel = (await res.json()) as any;
  const latest = String(rel.tag_name || current).replace(/^v/i, "");
  const hasUpdate = latest !== current && compareSemver(latest, current) > 0;
  return {
    currentVersion: current,
    latestVersion: latest,
    hasUpdate,
    releaseUrl: rel.html_url || "",
    releaseNotes: rel.body || "",
    publishedAt: rel.published_at || null,
  };
}

function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function wireIpc() {
  registerImportIpc({
    getMainWin: () => mainWin,
    getLibrary: () => library,
    broadcast,
    search: async (query) => (await innertube.search(query, settings.language)).tracks,
  });

  // Window controls
  ipcMain.on("win-minimize", () => mainWin?.minimize());
  ipcMain.on("win-toggle-maximize", () => {
    if (!mainWin) return;
    if (mainWin.isMaximized()) mainWin.unmaximize();
    else mainWin.maximize();
  });
  ipcMain.on("win-close", () => mainWin?.close());

  // Dynamic Island native click-through toggle
  ipcMain.on("island-ignore-mouse", (_ev, ignore: boolean) => {
    island.setIgnoreMouse(Boolean(ignore));
  });
  ipcMain.on("island-rect", (_ev, rect) => {
    island.setPillRect(rect && typeof rect === "object" ? rect : null);
  });
  ipcMain.on("island-hold", (_ev, hold: boolean) => {
    island.setHold(Boolean(hold));
  });

  // Settings & Library
  ipcMain.handle("get-settings", () => settings);
  ipcMain.handle("save-settings", (_ev, next: AppSettings) => {
    settings = next;
    storage.saveSettings(settings);
    discord.configure(settings.discordRpc, settings.discordClientId);
    registerHotkeys();
    island.applyConfig(settings.island);
    rebuildTrayMenu();
    void ytmEngine.setRate(settings.playbackRate);
    void ytmEngine.setEqualizer(settings.equalizer);
    ytmEngine.setNormalizeLoudness(settings.normalizeVolume);
    updateThumbarButtons(true);
    playback.playbackRate = settings.playbackRate;
    broadcast("settings-updated", settings);
    broadcastPlayback();
    return settings;
  });

  ipcMain.handle("get-library", () => library);
  ipcMain.handle("get-playback-state", () => playback);

  // YouTube Music Catalog
  ipcMain.handle("fetch-home-feed", async (_ev, params?: string) => {
    return innertube.fetchHome(settings.language, params);
  });

  ipcMain.handle("search-music", async (_ev, query: string) => {
    storage.pushSearchHistory(library, query);
    storage.scheduleSaveLibrary(library);
    return innertube.search(query, settings.language);
  });

  ipcMain.handle("fetch-collection", async (_ev, { browseId, kind }) => {
    return innertube.fetchCollection(browseId, kind, settings.language);
  });

  ipcMain.handle("fetch-radio-mix", async (_ev, videoId: string) => {
    return innertube.fetchRadioMix(videoId, settings.language);
  });

  ipcMain.handle("sync-ytm-playlists", async () => {
    const synced = await innertube.fetchSyncedPlaylists(settings.language);
    library.playlists = library.playlists.filter((p) => !p.isYtmSynced);
    library.playlists.push(...synced);
    storage.saveLibrary(library);
    broadcast("library-updated", library);
    return library.playlists;
  });

  // Playback Controls
  ipcMain.handle("play-track", async (_ev, { track, startSec = 0, autoplay = true }) => {
    const tr = track as Track;
    playback.track = tr;
    playback.currentTime = startSec;
    playback.duration = tr.durationSec || 0;
    playback.isPlaying = Boolean(autoplay);
    playback.isBuffering = Boolean(autoplay);
    playback.isFavorite = library.favorites.some((f) => f.id === tr.id);
    playback.currentLyric = null;
    playback.toastText = `${tr.title} — ${tr.artist}`;
    playback.toastSeq += 1;

    // Broadcast immediately BEFORE disk I/O so Dynamic Island updates in < 1ms
    broadcastPlayback();

    try {
      storage.pushHistory(library, tr);
      library.lastSession.track = tr;
      library.lastSession.positionSec = startSec;
      storage.scheduleSaveLibrary(library);
      broadcast("library-updated", library);
    } catch {
      // non-fatal disk save error should never block playback
    }

    await ytmEngine.playTrack(tr.id, startSec, Boolean(autoplay));
    void discord.updateTrack(tr, playback.isPlaying, startSec, playback.duration);
  });

  ipcMain.handle("toggle-play", async (_ev, wantPlaying?: boolean) => {
    const next = typeof wantPlaying === "boolean" ? wantPlaying : !playback.isPlaying;
    playback.isPlaying = next;
    playback.isBuffering = false;
    broadcastPlayback();
    broadcast("playback-tick", {
      track: playback.track,
      currentTime: playback.currentTime,
      duration: playback.duration,
      isPlaying: next,
      isBuffering: false,
      spectrum: playback.spectrum,
    });

    if (next) {
      if (playback.track) {
        await ytmEngine.play();
      }
    } else {
      await ytmEngine.pause();
    }
    if (playback.track) {
      void discord.updateTrack(
        playback.track,
        playback.isPlaying,
        playback.currentTime,
        playback.duration
      );
    }
  });

  ipcMain.handle("seek-to", async (_ev, seconds: number) => {
    const sec = Math.max(0, Number(seconds) || 0);
    playback.currentTime = sec;
    broadcast("playback-tick", {
      track: playback.track,
      currentTime: sec,
      duration: playback.duration,
      isPlaying: playback.isPlaying,
      isBuffering: playback.isBuffering,
      spectrum: playback.spectrum,
    });
    broadcastPlayback();
    await ytmEngine.seekTo(sec);
    if (playback.track) {
      void discord.updateTrack(playback.track, playback.isPlaying, sec, playback.duration, true);
    }
  });

  ipcMain.handle("set-volume", async (_ev, volume: number) => {
    const vol = Math.max(0, Math.min(100, Math.round(volume)));
    playback.volume = vol;
    playback.muted = vol === 0;
    playback.toastText = settings.language === "en" ? `Volume ${vol}%` : `Громкость ${vol}%`;
    playback.toastSeq += 1;
    library.lastSession.volume = vol;
    storage.scheduleSaveLibrary(library);
    broadcastPlayback();
    await ytmEngine.setVolume(vol);
  });

  ipcMain.handle("set-muted", async (_ev, muted: boolean) => {
    playback.muted = Boolean(muted);
    broadcastPlayback();
    await ytmEngine.setMuted(playback.muted);
  });

  ipcMain.handle("set-playback-rate", async (_ev, rate: number) => {
    const clamped = Math.max(0.5, Math.min(2.0, Number(rate) || 1.0));
    playback.playbackRate = clamped;
    settings.playbackRate = clamped;
    storage.scheduleSaveSettings(settings);
    broadcastPlayback();
    await ytmEngine.setRate(clamped);
  });

  ipcMain.handle("set-equalizer", async (_ev, eq: AppSettings["equalizer"]) => {
    settings.equalizer = eq;
    storage.scheduleSaveSettings(settings);
    await ytmEngine.setEqualizer(eq);
    // Only the island needs the push; the main window already holds this state (it sent it),
    // and re-broadcasting to it re-applied the theme on every fader step.
    island.send("settings-updated", settings);
    return settings.equalizer;
  });

  ipcMain.handle("sync-ui-metadata", (_ev, meta: any) => {
    if (Array.isArray(meta?.accentRgb)) playback.accentRgb = meta.accentRgb;
    if (meta?.currentLyric !== undefined) playback.currentLyric = meta.currentLyric;
    if (typeof meta?.shuffle === "boolean") playback.shuffle = meta.shuffle;
    if (typeof meta?.repeatMode === "string") playback.repeatMode = meta.repeatMode;
    broadcastPlayback();
  });

  ipcMain.handle("save-session", (_ev, { queue, queueIndex }) => {
    storage.updateLastSession(library, {
      track: playback.track || null,
      positionSec: playback.currentTime,
      volume: playback.volume,
      queue,
      queueIndex,
    });
    storage.scheduleSaveLibrary(library);
  });

  // Library Mutations
  ipcMain.handle("toggle-favorite", (_ev, track: Track) => {
    const added = storage.toggleFavorite(library, track);
    storage.saveLibrary(library);
    if (playback.track?.id === track.id) {
      playback.isFavorite = added;
      playback.toastText = added
        ? settings.language === "en"
          ? "Saved to Favorites"
          : "Добавлено в избранное"
        : settings.language === "en"
          ? "Removed from Favorites"
          : "Удалено из избранного";
      playback.toastSeq += 1;
    }
    void innertube.setLikeStatus(track.id, added, settings.language);
    broadcastPlayback();
    broadcast("library-updated", library);
    return library;
  });

  ipcMain.handle("create-playlist", (_ev, { name, description }) => {
    storage.createPlaylist(library, name, description);
    storage.saveLibrary(library);
    broadcast("library-updated", library);
    return library;
  });

  ipcMain.handle("add-to-playlist", (_ev, { playlistId, track }) => {
    storage.addTrackToPlaylist(library, playlistId, track);
    storage.saveLibrary(library);
    broadcast("library-updated", library);
    return library;
  });

  ipcMain.handle("remove-from-playlist", (_ev, { playlistId, trackId }) => {
    storage.removeTrackFromPlaylist(library, playlistId, trackId);
    storage.saveLibrary(library);
    broadcast("library-updated", library);
    return library;
  });

  ipcMain.handle("delete-playlist", (_ev, playlistId: string) => {
    storage.deletePlaylist(library, playlistId);
    storage.saveLibrary(library);
    broadcast("library-updated", library);
    return library;
  });

  ipcMain.handle("clear-history", () => {
    library.history = [];
    storage.saveLibrary(library);
    broadcast("library-updated", library);
    return library;
  });

  // Lyrics, Google Auth, Discord & Updates
  ipcMain.handle("fetch-lyrics", (_ev, { trackId, title, artist, album, durationSec }) => {
    return lyricsService.fetch(trackId, title, artist, album, durationSec);
  });

  ipcMain.handle("get-discord-status", () => discord.getStatus());
  ipcMain.handle("reconnect-discord", async () => {
    discord.configure(settings.discordRpc, settings.discordClientId);
    await discord.ensureConnected(true);
    if (playback.track) {
      await discord.updateTrack(
        playback.track,
        playback.isPlaying,
        playback.currentTime,
        playback.duration,
        true
      );
    }
    return discord.getStatus();
  });

  ipcMain.handle("open-google-login", async (_ev, route?: "ytm-first" | "direct") => {
    await ytmEngine.openGoogleLogin(route === "direct" ? "direct" : "ytm-first");
  });

  ipcMain.handle("get-detected-browsers", () => detectSystemBrowsers());
  ipcMain.handle("get-external-auth-progress", () => externalAuth.getProgress());
  ipcMain.handle("start-external-google-login", async (_ev, browserId?: string) => {
    return externalAuth.start(browserId);
  });
  ipcMain.handle("cancel-external-google-login", async () => {
    await externalAuth.cancel();
    return externalAuth.getProgress();
  });

  ipcMain.handle("logout-google", async () => {
    await ytmEngine.logoutGoogle();
    await refreshAuthAccount();
    return playback;
  });

  ipcMain.handle("import-google-cookies", async (_ev, raw: string) => {
    const ok = await ytmEngine.importCookiesString(raw);
    await refreshAuthAccount();
    return ok;
  });

  ipcMain.handle("check-updates", () => checkGithubUpdates());
  ipcMain.handle("open-external", (_ev, url: string) => {
    // Only real web links: never let a renderer open file://, ms-settings:, custom protocol handlers etc.
    try {
      const parsed = new URL(String(url));
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
      return shell.openExternal(parsed.toString());
    } catch {
      return false;
    }
  });

  // Dynamic Island Commands
  ipcMain.handle("toggle-island", () => toggleIslandVisibility());
  ipcMain.handle("island-action", (_ev, action: string) => {
    if (action === "show_main") {
      showMainWindow();
    } else if (action === "open_lyrics") {
      showMainWindow();
      broadcast("island-command", "open_lyrics");
    } else {
      broadcast("island-command", action);
    }
  });
}

// Set clean Chrome User-Agent BEFORE ready so all sessions & windows inherit authentic Chrome UA
app.userAgentFallback = buildCleanChromeUA();
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showMainWindow());

  void app.whenReady().then(async () => {
    settings = storage.loadSettings();
    library = storage.loadLibrary();
    playback = createInitialPlayback();

    discord = new DiscordRpcManager(
      settings.discordRpc,
      settings.discordClientId,
      (status) => broadcast("discord-status", status)
    );
    if (settings.discordRpc) {
      void discord.ensureConnected();
    }
    lyricsService = new LyricsService();

    ytmEngine = new YtmChromiumEngine({
      onAdBlocked: () => {
        playback.adBlockedCount += 1;
        // Coalesce: blocked tracker requests arrive in bursts; one full-state broadcast per second max
        if (!adBroadcastTimer) {
          adBroadcastTimer = setTimeout(() => {
            adBroadcastTimer = null;
            broadcastPlayback();
          }, 1000);
        }
      },
      onAuthCompleted: () => {
        void refreshAuthAccount();
      },
      onReady: () => {
        playback.ytmReady = true;
        broadcastPlayback();
      },
      onEnded: () => {
        broadcast("track-ended", undefined);
      },
      onMediaAction: handleMediaAction,
      onTelemetry: (data) => {
        playback.ytmReady = true;
        if (data.currentTime > 0 || !playback.isBuffering) {
          playback.currentTime = data.currentTime;
        }
        if (data.duration > 0) {
          playback.duration = data.duration;
        }
        const prevPlaying = playback.isPlaying;
        const prevBuf = playback.isBuffering;
        playback.isBuffering = data.isBuffering;
        if (!data.isBuffering) {
          playback.isPlaying = data.isPlaying;
        }
        playback.spectrum = data.spectrum;

        if (playback.track) {
          void discord.updateTrack(
            playback.track,
            playback.isPlaying,
            playback.currentTime,
            playback.duration
          );
        }

        // Send lightweight high-frequency tick ONLY (avoids full React tree re-renders in mainWin)
        // Includes track metadata for Dynamic Island self-healing sync (ignored by mainWin's useProgressStore)
        broadcast("playback-tick", {
          track: playback.track,
          currentTime: playback.currentTime,
          duration: playback.duration,
          isPlaying: playback.isPlaying,
          isBuffering: playback.isBuffering,
          spectrum: playback.spectrum,
        });

        // Only send full playback-state when play/buffering state actually transitions
        if (prevPlaying !== playback.isPlaying || prevBuf !== playback.isBuffering) {
          broadcastPlayback();
          updateThumbarButtons();
        }
      },
    });
    innertube = new InnertubeService(ytmEngine.ytmSession, ytmEngine.cleanChromeUA);
    externalAuth = new ExternalBrowserAuthManager(
      ytmEngine.ytmSession,
      (progress) => broadcast("external-auth-progress", progress),
      () => {
        ytmEngine.reloadAfterAuth();
      }
    );
    island = new DynamicIslandWindow(devMode);

    wireIpc();
    createMainWindow();
    await ytmEngine.initHiddenPlayer(playback.track?.id);
    await ytmEngine.setVolume(playback.volume);
    await ytmEngine.setRate(playback.playbackRate);
    await ytmEngine.setEqualizer(settings.equalizer);
    ytmEngine.setNormalizeLoudness(settings.normalizeVolume);
    island.create(settings.island, () => {
      island.send("settings-updated", settings);
      island.send("playback-state", playback);
    });
    setupTray();
    registerHotkeys();

    await refreshAuthAccount();
  });

  app.on("before-quit", () => {
    isQuitting = true;
    storage.flushSettings();
    if (library && playback) {
      library.lastSession.track = playback.track || null;
      library.lastSession.positionSec = playback.currentTime;
      library.lastSession.volume = playback.volume;
      try {
        storage.saveLibrary(library);
      } catch {
        storage.flushLibrary();
      }
    }
    globalShortcut.unregisterAll();
    discord?.clear();
    discord?.disconnect();
    externalAuth?.destroy();
    island?.destroy();
    ytmEngine?.destroy();
  });
}
