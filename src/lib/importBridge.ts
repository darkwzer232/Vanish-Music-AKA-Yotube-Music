import type { LibraryData, Track } from "../types/music";
import type {
  ImportAccountStatus,
  ImportedCollection,
  ImportJobProgress,
  ImportJobResult,
  ImportResult,
  ImportSaveRequest,
  MatchedTrack,
} from "../types/import";
import { api } from "./bridge";

/**
 * Import API for the renderer. In Electron it goes to the main process; in the plain-browser
 * preview it simulates every step with mock data so the screen can be designed and tested.
 */

type Listener<T> = (payload: T) => void;
const previewListeners = { progress: new Set<Listener<ImportJobProgress>>(), stage: new Set<Listener<string>>() };
const previewCancelled = new Set<string>();
let previewAccounts: ImportAccountStatus = { spotify: false, yandex: false, soundcloud: false };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ok = <T,>(data: T): ImportResult<T> => ({ ok: true, data });

const PREVIEW_COLLECTION = (name: string, service: ImportedCollection["service"], kind: "likes" | "playlist"): ImportedCollection => ({
  id: `${service}:${name}`,
  service,
  kind,
  name,
  tracks: [
    { title: "Midnight Telemetry", artist: "Kaito Waves", durationSec: 214 },
    { title: "Glass Harbor", artist: "Neon Atlas", durationSec: 198 },
    { title: "Paper Satellites", artist: "Lumen Drift", durationSec: 241 },
    { title: "Песня, которой нет", artist: "Неизвестный исполнитель", durationSec: 180 },
    { title: "Velvet Static", artist: "Kaito Waves", durationSec: 205 },
    { title: "Northbound", artist: "The Quiet Engines", durationSec: 233 },
  ],
});

export const importApi = {
  onProgress(cb: Listener<ImportJobProgress>): () => void {
    if (window.vanish) return window.vanish.on("import-progress", cb);
    previewListeners.progress.add(cb);
    return () => previewListeners.progress.delete(cb);
  },

  onStage(cb: Listener<string>): () => void {
    if (window.vanish) return window.vanish.on("import-stage", cb);
    previewListeners.stage.add(cb);
    return () => previewListeners.stage.delete(cb);
  },

  async accountStatus(): Promise<ImportResult<ImportAccountStatus>> {
    if (window.vanish) return window.vanish.importAccountStatus();
    return ok({ ...previewAccounts });
  },

  async spotifyRedirectUri(): Promise<string> {
    if (window.vanish) return window.vanish.importSpotifyRedirectUri();
    return "http://127.0.0.1:43821/callback";
  },

  async connect(service: keyof ImportAccountStatus, clientId?: string): Promise<ImportResult<ImportAccountStatus>> {
    if (window.vanish) return window.vanish.importConnect(service, clientId);
    await wait(700);
    if (service === "spotify" && !/^[a-f0-9]{32}$/i.test(clientId || "")) {
      return { ok: false, error: "Укажите Client ID своего приложения Spotify (32 символа)" };
    }
    previewAccounts = { ...previewAccounts, [service]: true };
    return ok({ ...previewAccounts });
  },

  async disconnect(service: keyof ImportAccountStatus): Promise<ImportResult<ImportAccountStatus>> {
    if (window.vanish) return window.vanish.importDisconnect(service);
    previewAccounts = { ...previewAccounts, [service]: false };
    return ok({ ...previewAccounts });
  },

  async loadLink(url: string): Promise<ImportResult<ImportedCollection[]>> {
    if (window.vanish) return window.vanish.importLoadLink(url);
    await wait(600);
    if (/spotify/.test(url)) return ok([PREVIEW_COLLECTION("Chill Mix", "spotify", "playlist")]);
    if (/yandex/.test(url)) return ok([PREVIEW_COLLECTION("Плейлист дня", "yandex", "playlist")]);
    if (/soundcloud/.test(url)) return ok([PREVIEW_COLLECTION("Late night set", "soundcloud", "playlist")]);
    return { ok: false, error: "Поддерживаются ссылки Spotify, Яндекс Музыки и SoundCloud" };
  },

  async loadAccount(service: keyof ImportAccountStatus): Promise<ImportResult<ImportedCollection[]>> {
    if (window.vanish) return window.vanish.importLoadAccount(service);
    for (const s of ["любимые треки", "плейлисты"]) {
      previewListeners.stage.forEach((cb) => cb(`${service}: ${s}…`));
      await wait(400);
    }
    const label = service === "spotify" ? "Spotify" : service === "yandex" ? "Яндекс" : "SoundCloud";
    return ok([
      PREVIEW_COLLECTION(`${label} — Любимые треки`, service, "likes"),
      PREVIEW_COLLECTION("Дорога", service, "playlist"),
      PREVIEW_COLLECTION("Для работы", service, "playlist"),
    ]);
  },

  async loadText(text: string, name?: string): Promise<ImportResult<ImportedCollection[]>> {
    if (window.vanish) return window.vanish.importLoadText(text, name);
    const tracks = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const m = l.match(/^(.+?)\s+[-–—]\s+(.+)$/);
        return m ? { artist: m[1], title: m[2] } : { artist: "", title: l };
      });
    if (!tracks.length) return { ok: false, error: "Не нашёл ни одной песни" };
    return ok([{ id: "file:list", service: "file", kind: "playlist", name: name || "Мой список", tracks }]);
  },

  async pickFiles(): Promise<ImportResult<ImportedCollection[]>> {
    if (window.vanish) return window.vanish.importPickFiles();
    await wait(300);
    return ok([PREVIEW_COLLECTION("YourLibrary", "file", "likes"), PREVIEW_COLLECTION("Playlist1", "file", "playlist")]);
  },

  async match(jobId: string, collections: ImportedCollection[]): Promise<ImportResult<ImportJobResult>> {
    if (window.vanish) return window.vanish.importMatch(jobId, collections);
    const result: ImportJobResult = { jobId, collections: [] };
    const pool = (await api.searchMusic("preview")).tracks;
    for (const col of collections) {
      const counts = { matched: 0, weak: 0, missing: 0 };
      const results: MatchedTrack[] = [];
      for (const [i, src] of col.tracks.entries()) {
        if (previewCancelled.has(jobId)) break;
        await wait(180);
        const status: MatchedTrack["status"] = /нет/.test(src.title) ? "missing" : i % 5 === 2 ? "weak" : "matched";
        counts[status] += 1;
        const base: Track | undefined = pool[i % Math.max(1, pool.length)];
        results.push({
          source: src,
          status,
          score: status === "matched" ? 0.93 : status === "weak" ? 0.61 : 0.2,
          match: status === "missing" || !base ? null : { ...base, id: `${base.id}-${i}`, title: src.title, artist: src.artist },
        });
        previewListeners.progress.forEach((cb) =>
          cb({ jobId, state: "matching", collectionName: col.name, done: i + 1, total: col.tracks.length, ...counts })
        );
      }
      const { tracks: _t, ...meta } = col;
      result.collections.push({ collection: meta, results });
      if (previewCancelled.has(jobId)) break;
    }
    previewCancelled.delete(jobId);
    return ok(result);
  },

  async cancel(jobId: string): Promise<void> {
    if (window.vanish) {
      await window.vanish.importCancel(jobId);
      return;
    }
    previewCancelled.add(jobId);
  },

  async save(
    req: ImportSaveRequest
  ): Promise<ImportResult<{ added: number; createdPlaylists: string[]; library: LibraryData }>> {
    if (window.vanish) return window.vanish.importSave(req);
    const lib = await api.getLibrary();
    let added = 0;
    for (const item of req.items) {
      if (item.kind === "likes" && req.likesToFavorites) {
        lib.favorites.unshift(...item.tracks);
      } else {
        lib.playlists.unshift({
          id: `pl_preview_${Date.now()}_${added}`,
          name: item.name,
          description: "Импортировано в Vanish Sound",
          cover: item.tracks[0]?.thumbnail || null,
          tracks: item.tracks,
          isYtmSynced: false,
          browseId: null,
          createdAt: Math.floor(Date.now() / 1000),
        });
      }
      added += item.tracks.length;
    }
    return ok({ added, createdPlaylists: [], library: lib });
  },
};
