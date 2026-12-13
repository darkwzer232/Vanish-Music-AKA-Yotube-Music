/**
 * IPC for importing songs from Spotify / Yandex Music / SoundCloud / files into the library.
 * Flow: load collections -> match on YouTube Music (progress events) -> save chosen results.
 */
import { BrowserWindow, dialog, ipcMain } from "electron";
import fs from "node:fs";
import path from "node:path";
import * as storage from "./storage";
import type { LibraryData, Track } from "./types";
import type { ImportedCollection, ImportJobProgress, ImportJobResult, ImportSaveRequest } from "./importTypes";
import { parseImportFile } from "./importParsers";
import { matchAll } from "./importMatcher";
import {
  accountStatus,
  connectSoundcloud,
  connectSpotify,
  connectSpotifyBrowser,
  connectYandex,
  disconnectAccount,
  ImportError,
  loadFromLink,
  loadSoundcloudAccount,
  loadSpotifyAccount,
  loadYandexAccount,
  SPOTIFY_REDIRECT_URI,
} from "./importSources";

type Service = "spotify" | "yandex" | "soundcloud";

interface Deps {
  getMainWin: () => BrowserWindow | null;
  getLibrary: () => LibraryData;
  broadcast: (channel: string, payload: unknown) => void;
  search: (query: string) => Promise<Track[]>;
}

const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** Errors go back to the renderer as { ok:false, error } instead of rejected invokes (which log noisy stacks). */
async function wrap<T>(fn: () => Promise<T>): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    const msg = err instanceof ImportError ? err.message : err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}

export function registerImportIpc(deps: Deps) {
  const jobs = new Map<string, { cancelled: boolean }>();
  const stage = (text: string) => deps.broadcast("import-stage", text);

  ipcMain.handle("import-account-status", () => wrap(() => accountStatus()));
  ipcMain.handle("import-spotify-redirect-uri", () => SPOTIFY_REDIRECT_URI);

  ipcMain.handle("import-connect", (_ev, { service, clientId }: { service: Service; clientId?: string }) =>
    wrap(async () => {
      // A developer Client ID is optional now: without one, sign in through the real browser
      if (service === "spotify") await (clientId && clientId.trim() ? connectSpotify(clientId) : connectSpotifyBrowser());
      else if (service === "yandex") await connectYandex(deps.getMainWin());
      else await connectSoundcloud(deps.getMainWin());
      return accountStatus();
    })
  );

  ipcMain.handle("import-disconnect", (_ev, service: Service) =>
    wrap(async () => {
      await disconnectAccount(service);
      return accountStatus();
    })
  );

  ipcMain.handle("import-load-link", (_ev, url: string) => wrap(() => loadFromLink(String(url || ""))));

  ipcMain.handle("import-load-account", (_ev, service: Service) =>
    wrap(() =>
      service === "spotify"
        ? loadSpotifyAccount(stage)
        : service === "yandex"
          ? loadYandexAccount(stage)
          : loadSoundcloudAccount(stage)
    )
  );

  ipcMain.handle("import-load-text", (_ev, { text, name }: { text: string; name?: string }) =>
    wrap(async () => {
      const cols = parseImportFile(String(text || ""), name || "Список.txt");
      if (!cols.length) throw new ImportError("Не нашёл ни одной песни. Пишите по одной на строку: «Исполнитель — Название».");
      return cols;
    })
  );

  ipcMain.handle("import-pick-files", () =>
    wrap(async () => {
      const win = deps.getMainWin();
      const opts: Electron.OpenDialogOptions = {
        title: "Файлы для импорта",
        properties: ["openFile", "multiSelections"],
        filters: [
          { name: "Плейлисты и экспорт", extensions: ["json", "csv", "txt", "m3u", "m3u8", "tsv"] },
          { name: "Все файлы", extensions: ["*"] },
        ],
      };
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      if (res.canceled) return [] as ImportedCollection[];
      const out: ImportedCollection[] = [];
      for (const file of res.filePaths) {
        const st = fs.statSync(file);
        if (st.size > MAX_FILE_BYTES) throw new ImportError(`${path.basename(file)}: файл больше 20 МБ`);
        out.push(...parseImportFile(fs.readFileSync(file, "utf8"), path.basename(file)));
      }
      if (!out.length) throw new ImportError("В выбранных файлах не нашлось песен");
      return out;
    })
  );

  ipcMain.handle("import-match", (_ev, { jobId, collections }: { jobId: string; collections: ImportedCollection[] }) =>
    wrap(async (): Promise<ImportJobResult> => {
      const job = { cancelled: false };
      jobs.set(jobId, job);
      const result: ImportJobResult = { jobId, collections: [] };
      try {
        for (const col of collections) {
          const counts = { matched: 0, weak: 0, missing: 0 };
          const send = (state: ImportJobProgress["state"], done: number) =>
            deps.broadcast("import-progress", {
              jobId,
              state,
              collectionName: col.name,
              done,
              total: col.tracks.length,
              ...counts,
            } satisfies ImportJobProgress);
          send("matching", 0);
          let lastSent = 0;
          const results = await matchAll(
            col.tracks,
            deps.search,
            (done, r) => {
              counts[r.status] += 1;
              const now = Date.now();
              if (now - lastSent > 150 || done === col.tracks.length) {
                lastSent = now;
                send("matching", done);
              }
            },
            () => job.cancelled
          );
          const { tracks: _drop, ...meta } = col;
          result.collections.push({ collection: meta, results });
          if (job.cancelled) {
            send("cancelled", results.length);
            break;
          }
        }
        return result;
      } finally {
        jobs.delete(jobId);
      }
    })
  );

  ipcMain.handle("import-cancel", (_ev, jobId: string) => {
    const job = jobs.get(jobId);
    if (job) job.cancelled = true;
    return true;
  });

  ipcMain.handle("import-save", (_ev, req: ImportSaveRequest) =>
    wrap(async () => {
      const library = deps.getLibrary();
      let added = 0;
      const createdPlaylists: string[] = [];
      for (const item of req.items || []) {
        const tracks = (item.tracks || []).filter((t) => t && typeof t.id === "string" && t.id);
        if (!tracks.length) continue;
        if (item.kind === "likes" && req.likesToFavorites) {
          const have = new Set(library.favorites.map((t) => t.id));
          // Keep the source order at the top of Favorites
          const fresh = tracks.filter((t) => !have.has(t.id));
          library.favorites.unshift(...fresh);
          added += fresh.length;
        } else {
          const pl = storage.createPlaylist(library, uniqueName(library, item.name), "Импортировано в Vanish Sound");
          for (const t of tracks) storage.addTrackToPlaylist(library, pl.id, t);
          added += pl.tracks.length;
          createdPlaylists.push(pl.id);
        }
      }
      storage.saveLibrary(library);
      deps.broadcast("library-updated", library);
      return { added, createdPlaylists, library };
    })
  );
}

function uniqueName(library: LibraryData, base: string) {
  const name = (base || "Импорт").trim().slice(0, 100);
  const taken = new Set(library.playlists.map((p) => p.name));
  if (!taken.has(name)) return name;
  for (let i = 2; i < 1000; i++) if (!taken.has(`${name} (${i})`)) return `${name} (${i})`;
  return `${name} ${Date.now()}`;
}
