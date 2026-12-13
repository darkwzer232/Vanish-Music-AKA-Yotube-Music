import { contextBridge, ipcRenderer } from "electron";

const api = {
  // Settings & Library
  getSettings: () => ipcRenderer.invoke("get-settings"),
  saveSettings: (settings: unknown) => ipcRenderer.invoke("save-settings", settings),
  getLibrary: () => ipcRenderer.invoke("get-library"),
  getPlaybackState: () => ipcRenderer.invoke("get-playback-state"),

  // YouTube Music Catalog
  fetchHomeFeed: (params?: string) => ipcRenderer.invoke("fetch-home-feed", params),
  searchMusic: (query: string) => ipcRenderer.invoke("search-music", query),
  fetchCollection: (browseId: string, kind: string) =>
    ipcRenderer.invoke("fetch-collection", { browseId, kind }),
  fetchRadioMix: (videoId: string) => ipcRenderer.invoke("fetch-radio-mix", videoId),
  syncYtmPlaylists: () => ipcRenderer.invoke("sync-ytm-playlists"),

  // Playback Controls
  playTrack: (track: unknown, startSec = 0, autoplay = true) =>
    ipcRenderer.invoke("play-track", { track, startSec, autoplay }),
  togglePlay: (wantPlaying?: boolean) => ipcRenderer.invoke("toggle-play", wantPlaying),
  seekTo: (seconds: number) => ipcRenderer.invoke("seek-to", seconds),
  setVolume: (volume: number) => ipcRenderer.invoke("set-volume", volume),
  setMuted: (muted: boolean) => ipcRenderer.invoke("set-muted", muted),
  setPlaybackRate: (rate: number) => ipcRenderer.invoke("set-playback-rate", rate),
  setEqualizer: (eq: unknown) => ipcRenderer.invoke("set-equalizer", eq),
  syncUiMetadata: (meta: unknown) => ipcRenderer.invoke("sync-ui-metadata", meta),
  saveSession: (queue: unknown, queueIndex: number) =>
    ipcRenderer.invoke("save-session", { queue, queueIndex }),

  // Library Mutations
  toggleFavorite: (track: unknown) => ipcRenderer.invoke("toggle-favorite", track),
  createPlaylist: (name: string, description: string) =>
    ipcRenderer.invoke("create-playlist", { name, description }),
  addToPlaylist: (playlistId: string, track: unknown) =>
    ipcRenderer.invoke("add-to-playlist", { playlistId, track }),
  removeFromPlaylist: (playlistId: string, trackId: string) =>
    ipcRenderer.invoke("remove-from-playlist", { playlistId, trackId }),
  deletePlaylist: (playlistId: string) => ipcRenderer.invoke("delete-playlist", playlistId),
  clearHistory: () => ipcRenderer.invoke("clear-history"),

  // Lyrics, Google Auth, Discord & Updates
  fetchLyrics: (payload: unknown) => ipcRenderer.invoke("fetch-lyrics", payload),
  getDiscordStatus: () => ipcRenderer.invoke("get-discord-status"),
  reconnectDiscord: () => ipcRenderer.invoke("reconnect-discord"),
  openGoogleLogin: (route?: "ytm-first" | "direct") => ipcRenderer.invoke("open-google-login", route),
  getDetectedBrowsers: () => ipcRenderer.invoke("get-detected-browsers"),
  getExternalAuthProgress: () => ipcRenderer.invoke("get-external-auth-progress"),
  startExternalGoogleLogin: (browserId?: string) =>
    ipcRenderer.invoke("start-external-google-login", browserId),
  cancelExternalGoogleLogin: () => ipcRenderer.invoke("cancel-external-google-login"),
  logoutGoogle: () => ipcRenderer.invoke("logout-google"),
  importGoogleCookies: (raw: string) => ipcRenderer.invoke("import-google-cookies", raw),
  checkUpdates: () => ipcRenderer.invoke("check-updates"),
  openExternal: (url: string) => ipcRenderer.invoke("open-external", url),

  // Import from other services
  importAccountStatus: () => ipcRenderer.invoke("import-account-status"),
  importSpotifyRedirectUri: () => ipcRenderer.invoke("import-spotify-redirect-uri"),
  importConnect: (service: string, clientId?: string) =>
    ipcRenderer.invoke("import-connect", { service, clientId }),
  importDisconnect: (service: string) => ipcRenderer.invoke("import-disconnect", service),
  importLoadLink: (url: string) => ipcRenderer.invoke("import-load-link", url),
  importLoadAccount: (service: string) => ipcRenderer.invoke("import-load-account", service),
  importLoadText: (text: string, name?: string) => ipcRenderer.invoke("import-load-text", { text, name }),
  importPickFiles: () => ipcRenderer.invoke("import-pick-files"),
  importMatch: (jobId: string, collections: unknown) =>
    ipcRenderer.invoke("import-match", { jobId, collections }),
  importCancel: (jobId: string) => ipcRenderer.invoke("import-cancel", jobId),
  importSave: (req: unknown) => ipcRenderer.invoke("import-save", req),

  // Dynamic Island
  toggleIsland: () => ipcRenderer.invoke("toggle-island"),
  setIslandIgnoreMouse: (ignore: boolean) => ipcRenderer.send("island-ignore-mouse", ignore),
  setIslandRect: (rect: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.send("island-rect", rect),
  setIslandHold: (hold: boolean) => ipcRenderer.send("island-hold", hold),
  islandAction: (action: string) => ipcRenderer.invoke("island-action", action),

  // Window Chrome
  minimizeWindow: () => ipcRenderer.send("win-minimize"),
  toggleMaximizeWindow: () => ipcRenderer.send("win-toggle-maximize"),
  closeWindow: () => ipcRenderer.send("win-close"),

  // Event Subscription
  on: (channel: string, listener: (payload: any) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, data: any) => listener(data);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld("vanish", api);
