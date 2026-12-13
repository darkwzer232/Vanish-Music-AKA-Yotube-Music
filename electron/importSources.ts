/**
 * Fetches song lists from other services.
 *
 *  Spotify    link: public embed page (first 100 tracks)       account: official OAuth PKCE (user's own Client ID)
 *  Yandex     link: public api.music.yandex.net endpoints        account: OAuth token (unofficial, Yandex Music client id)
 *  SoundCloud link: page rendered in a hidden window, read DOM   account: sign in on soundcloud.com, then read /you/likes
 *
 * Nothing here plays audio from those services: lists are matched to YouTube Music afterwards.
 */
import { BrowserWindow, app, safeStorage, session, shell } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { ImportedCollection, ImportedTrack } from "./importTypes";
import { parseIsoDuration } from "./importParsers";
import { loginInSystemBrowser, NoSystemBrowserError } from "./systemBrowserLogin";

const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${
  process.versions.chrome || "134.0.0.0"
} Safari/537.36`;
const FETCH_TIMEOUT = 15_000;

export const SPOTIFY_REDIRECT_PORT = 43821;
export const SPOTIFY_REDIRECT_URI = `http://127.0.0.1:${SPOTIFY_REDIRECT_PORT}/callback`;
const SPOTIFY_SCOPES = "user-library-read playlist-read-private playlist-read-collaborative";

// Public client id of the Yandex Music desktop/Android app — the only way to get a music-scoped token.
const YANDEX_OAUTH_CLIENT_ID = "23cabbbdc6cd418abb4b39c32c41195d";
const YANDEX_API = "https://api.music.yandex.net";
const SOUNDCLOUD_PARTITION = "persist:import-soundcloud";
const YANDEX_PARTITION = "persist:import-yandex";
const SPOTIFY_PARTITION = "persist:import-spotify";

export class ImportError extends Error {}

// ───────────────────────── token storage (encrypted with OS keychain via safeStorage) ─────────────────────────

interface TokenFile {
  spotify?: { refreshToken: string; accessToken?: string; expiresAt?: number; clientId: string };
  yandex?: { accessToken: string };
}

function tokenPath() {
  return path.join(app.getPath("appData"), "vanish-sound", "import-tokens.bin");
}

function readTokens(): TokenFile {
  try {
    const raw = fs.readFileSync(tokenPath());
    const json = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString("utf8");
    return JSON.parse(json) as TokenFile;
  } catch {
    return {};
  }
}

function writeTokens(next: TokenFile) {
  const json = JSON.stringify(next);
  const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(json) : Buffer.from(json, "utf8");
  fs.mkdirSync(path.dirname(tokenPath()), { recursive: true });
  fs.writeFileSync(tokenPath(), data);
}

export async function accountStatus(): Promise<{ spotify: boolean; yandex: boolean; soundcloud: boolean }> {
  const t = readTokens();
  const scCookies = await session.fromPartition(SOUNDCLOUD_PARTITION).cookies.get({ name: "oauth_token" });
  const spCookies = await session.fromPartition(SPOTIFY_PARTITION).cookies.get({ name: "sp_dc" });
  return {
    spotify: Boolean(t.spotify?.refreshToken) || spCookies.length > 0,
    yandex: Boolean(t.yandex?.accessToken),
    soundcloud: scCookies.length > 0,
  };
}

export async function disconnectAccount(service: "spotify" | "yandex" | "soundcloud") {
  const t = readTokens();
  if (service === "spotify") {
    delete t.spotify;
    spotifyWebToken = null;
    await session.fromPartition(SPOTIFY_PARTITION).clearStorageData();
  }
  if (service === "yandex") {
    delete t.yandex;
    await session.fromPartition(YANDEX_PARTITION).clearStorageData();
  }
  if (service === "soundcloud") await session.fromPartition(SOUNDCLOUD_PARTITION).clearStorageData();
  writeTokens(t);
}

// ───────────────────────── helpers ─────────────────────────

async function getJson(url: string, headers: Record<string, string> = {}): Promise<any> {
  const res = await fetch(url, { headers: { "User-Agent": UA, ...headers }, signal: AbortSignal.timeout(FETCH_TIMEOUT) });
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    // not JSON
  }
  if (!res.ok) {
    const reason = data?.error?.name || data?.error?.message || data?.error || `HTTP ${res.status}`;
    throw new ImportError(String(reason));
  }
  return data ?? text;
}

function track(title: unknown, artist: unknown, album?: unknown, durationSec?: number | null): ImportedTrack | null {
  const t = typeof title === "string" ? title.trim() : "";
  if (!t) return null;
  return {
    title: t,
    artist: typeof artist === "string" ? artist.trim() : "",
    album: typeof album === "string" && album.trim() ? album.trim() : null,
    durationSec: durationSec && durationSec > 0 ? Math.round(durationSec) : null,
  };
}

const nonNull = <T,>(x: T | null | undefined): x is T => Boolean(x);

// ───────────────────────── link dispatch ─────────────────────────

export async function loadFromLink(rawUrl: string): Promise<ImportedCollection[]> {
  const input = rawUrl.trim();
  const spotifyUri = input.match(/^spotify:(playlist|album|track):([A-Za-z0-9]+)/);
  if (spotifyUri) return [await spotifyLink(spotifyUri[1] as SpotifyKind, spotifyUri[2])];

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new ImportError("Это не похоже на ссылку");
  }
  const host = url.hostname.replace(/^www\./, "");

  if (host === "open.spotify.com" || host === "spotify.link") {
    const m = url.pathname.match(/\/(playlist|album|track)\/([A-Za-z0-9]+)/);
    if (!m) throw new ImportError("Поддерживаются ссылки Spotify на плейлист, альбом или трек");
    return [await spotifyLink(m[1] as SpotifyKind, m[2])];
  }
  if (/^music\.yandex\.(ru|com|by|kz|uz)$/.test(host)) return [await yandexLink(url)];
  if (host === "soundcloud.com" || host === "m.soundcloud.com" || host === "on.soundcloud.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    // A bare profile link (soundcloud.com/name) means "this person's likes"
    if (host !== "on.soundcloud.com" && parts.length === 1) {
      return [await soundcloudPage(`https://soundcloud.com/${parts[0]}/likes`, true)];
    }
    return [await soundcloudPage(url.toString(), parts[parts.length - 1] === "likes")];
  }
  throw new ImportError("Поддерживаются ссылки Spotify, Яндекс Музыки и SoundCloud");
}

// ───────────────────────── Spotify ─────────────────────────

type SpotifyKind = "playlist" | "album" | "track";

async function spotifyLink(kind: SpotifyKind, id: string): Promise<ImportedCollection> {
  // With a connected account, owned playlists and albums come complete from the Web API
  const token = await spotifyAnyToken().catch(() => null);
  if (token && kind === "album") {
    const album = await spotifyApi(token, `/albums/${id}`);
    const tracks = await spotifyPaged(token, `/albums/${id}/tracks?limit=50`, (it: any) =>
      track(it?.name, (it?.artists || []).map((a: any) => a.name).join(", "), album?.name, (it?.duration_ms || 0) / 1000)
    );
    return { id: `spotify:album:${id}`, service: "spotify", kind: "playlist", name: album?.name || "Spotify album", tracks };
  }
  if (token && kind === "playlist") {
    try {
      const meta = await spotifyApi(token, `/playlists/${id}?fields=name`);
      const tracks = await spotifyPlaylistItems(token, id);
      return { id: `spotify:playlist:${id}`, service: "spotify", kind: "playlist", name: meta?.name || "Spotify playlist", tracks };
    } catch {
      // Since 2026 the items endpoint is limited to playlists you own/collaborate on -> embed fallback
    }
  }
  return spotifyEmbed(kind, id);
}

/** Public embed page: works without login, returns up to 100 tracks. */
export async function spotifyEmbed(kind: SpotifyKind, id: string): Promise<ImportedCollection> {
  const html: string = await getJson(`https://open.spotify.com/embed/${kind}/${id}`);
  const m = String(html).match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m) throw new ImportError("Spotify не отдал список треков (плейлист приватный?)");
  const entity = JSON.parse(m[1])?.props?.pageProps?.state?.data?.entity;
  if (!entity) throw new ImportError("Spotify не отдал список треков (плейлист приватный?)");
  const list: any[] = Array.isArray(entity.trackList) ? entity.trackList : [entity];
  const tracks = list
    .map((t) => track(t.title ?? t.name, t.subtitle ?? (t.artists || []).map((a: any) => a.name).join(", "), null, (t.duration || 0) / 1000))
    .filter(nonNull);
  return {
    id: `spotify:${kind}:${id}`,
    service: "spotify",
    kind: "playlist",
    name: entity.name || entity.title || "Spotify",
    tracks,
    truncatedNote:
      tracks.length >= 100
        ? "Публичная страница Spotify отдаёт только первые 100 треков. Подключите аккаунт Spotify или загрузите файл экспорта, чтобы получить весь список."
        : null,
  };
}

function base64url(buf: Buffer) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Authorization Code + PKCE through the user's normal browser and a loopback redirect. */
export async function connectSpotify(clientId: string): Promise<void> {
  const cid = clientId.trim();
  if (!/^[a-f0-9]{32}$/i.test(cid)) {
    throw new ImportError("Укажите Client ID своего приложения Spotify (32 символа) в настройках импорта");
  }
  const verifier = base64url(crypto.randomBytes(48));
  const challenge = base64url(crypto.createHash("sha256").update(verifier).digest());
  const state = base64url(crypto.randomBytes(12));

  const code = await new Promise<string>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url || "/", SPOTIFY_REDIRECT_URI);
      if (u.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const ok = u.searchParams.get("state") === state && u.searchParams.get("code");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<html><body style="font-family:sans-serif;background:#09090b;color:#eee;display:grid;place-items:center;height:100vh"><h2>${
          ok ? "Spotify подключён — можно вернуться в Vanish Sound" : "Вход отменён"
        }</h2></body></html>`
      );
      clearTimeout(timer);
      server.close();
      if (ok) resolve(u.searchParams.get("code")!);
      else reject(new ImportError(u.searchParams.get("error") || "Вход в Spotify отменён"));
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new ImportError("Время ожидания входа в Spotify истекло"));
    }, 5 * 60_000);
    server.on("error", (e) => {
      clearTimeout(timer);
      reject(new ImportError(`Не удалось открыть порт ${SPOTIFY_REDIRECT_PORT}: ${e.message}`));
    });
    server.listen(SPOTIFY_REDIRECT_PORT, "127.0.0.1", () => {
      const auth = new URL("https://accounts.spotify.com/authorize");
      auth.search = new URLSearchParams({
        client_id: cid,
        response_type: "code",
        redirect_uri: SPOTIFY_REDIRECT_URI,
        code_challenge_method: "S256",
        code_challenge: challenge,
        scope: SPOTIFY_SCOPES,
        state,
      }).toString();
      void shell.openExternal(auth.toString());
    });
  });

  const tok = await spotifyTokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: SPOTIFY_REDIRECT_URI,
    client_id: cid,
    code_verifier: verifier,
  });
  const t = readTokens();
  t.spotify = { clientId: cid, refreshToken: tok.refresh_token, accessToken: tok.access_token, expiresAt: Date.now() + (tok.expires_in - 60) * 1000 };
  writeTokens(t);
}

async function spotifyTokenRequest(body: Record<string, string>): Promise<any> {
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ImportError(data?.error_description || data?.error || `Spotify HTTP ${res.status}`);
  return data;
}

async function spotifyAccessToken(): Promise<string | null> {
  const t = readTokens();
  const sp = t.spotify;
  if (!sp?.refreshToken) return null;
  if (sp.accessToken && sp.expiresAt && Date.now() < sp.expiresAt) return sp.accessToken;
  const tok = await spotifyTokenRequest({ grant_type: "refresh_token", refresh_token: sp.refreshToken, client_id: sp.clientId });
  t.spotify = {
    ...sp,
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token || sp.refreshToken, // PKCE refresh tokens rotate
    expiresAt: Date.now() + (tok.expires_in - 60) * 1000,
  };
  writeTokens(t);
  return tok.access_token;
}

function spotifyApi(token: string, pathOrUrl: string) {
  const url = pathOrUrl.startsWith("http") ? pathOrUrl : `https://api.spotify.com/v1${pathOrUrl}`;
  return getJson(url, { Authorization: `Bearer ${token}` });
}

async function spotifyPaged(token: string, first: string, map: (item: any) => ImportedTrack | null, cap = 10_000) {
  const out: ImportedTrack[] = [];
  let next: string | null = first;
  while (next && out.length < cap) {
    const page: any = await spotifyApi(token, next);
    for (const it of page?.items || []) {
      const t = map(it);
      if (t) out.push(t);
    }
    next = page?.next || null;
  }
  return out;
}

function spotifyItemTrack(it: any): ImportedTrack | null {
  const t = it?.item ?? it?.track; // field renamed "track" -> "item" in the 2026 playlist API
  if (!t || t.type === "episode") return null;
  return track(t.name, (t.artists || []).map((a: any) => a.name).join(", "), t.album?.name, (t.duration_ms || 0) / 1000);
}

async function spotifyPlaylistItems(token: string, id: string) {
  try {
    return await spotifyPaged(token, `/playlists/${id}/items?limit=100`, spotifyItemTrack);
  } catch {
    // older endpoint, still accepted for web-player tokens
    return spotifyPaged(token, `/playlists/${id}/tracks?limit=100`, spotifyItemTrack);
  }
}

// ── Spotify sign-in through the user's real browser (no developer Client ID needed) ──

let spotifyWebToken: { token: string; expiresAt: number } | null = null;

/** Sign in on accounts.spotify.com in Chrome/Edge; Google/Apple/Facebook sign-in work there. */
export async function connectSpotifyBrowser(): Promise<void> {
  try {
    await loginInSystemBrowser({
      startUrl: "https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2F",
      cookieDomains: ["spotify.com"],
      isSignedIn: (cookies) => cookies.some((c) => c.name === "sp_dc" && c.domain.endsWith("spotify.com")),
      target: session.fromPartition(SPOTIFY_PARTITION),
    });
  } catch (err) {
    if (err instanceof NoSystemBrowserError) {
      throw new ImportError("Для входа нужен Chrome, Edge или Brave. Либо используйте вход через свой Client ID ниже.");
    }
    throw new ImportError(err instanceof Error ? err.message : String(err));
  }
  spotifyWebToken = null;
}

/**
 * Open the Spotify web player (signed in with the copied cookies) in a hidden window and take
 * the access token it uses for its own API calls. Valid ~1 hour, cached in memory only.
 */
async function spotifyTokenFromWebPlayer(): Promise<string | null> {
  if (spotifyWebToken && Date.now() < spotifyWebToken.expiresAt) return spotifyWebToken.token;
  const ses = session.fromPartition(SPOTIFY_PARTITION);
  if (!(await ses.cookies.get({ name: "sp_dc" })).length) return null;

  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 800,
    webPreferences: { partition: SPOTIFY_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setAudioMuted(true);
  try {
    const token = await new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 25_000);
      ses.webRequest.onBeforeSendHeaders({ urls: ["https://*.spotify.com/*"] }, (details, cb) => {
        const auth = details.requestHeaders["authorization"] || details.requestHeaders["Authorization"];
        if (typeof auth === "string" && auth.startsWith("Bearer ") && auth.length > 60) {
          clearTimeout(timer);
          resolve(auth.slice(7));
        }
        cb({ requestHeaders: details.requestHeaders });
      });
      void win.loadURL("https://open.spotify.com/collection/tracks", { userAgent: UA }).catch(() => {});
    });
    if (!token) return null;
    spotifyWebToken = { token, expiresAt: Date.now() + 45 * 60_000 };
    return token;
  } finally {
    ses.webRequest.onBeforeSendHeaders(null);
    if (!win.isDestroyed()) win.destroy();
  }
}

/** Developer-app token if the user set one up, otherwise the signed-in web player's token. */
async function spotifyAnyToken(): Promise<string | null> {
  const own = await spotifyAccessToken().catch(() => null);
  if (own) return own;
  return spotifyTokenFromWebPlayer();
}

export async function loadSpotifyAccount(onStage: (text: string) => void): Promise<ImportedCollection[]> {
  const token = await spotifyAnyToken();
  if (!token) throw new ImportError("Spotify не пустил: войдите в аккаунт заново");
  const me = await spotifyApi(token, "/me");
  onStage("Spotify: любимые треки…");
  const liked = await spotifyPaged(token, "/me/tracks?limit=50", (it) => spotifyItemTrack(it));
  const out: ImportedCollection[] = [
    { id: "spotify:likes", service: "spotify", kind: "likes", name: "Spotify — Любимые треки", tracks: liked },
  ];

  const playlists: any[] = [];
  let next: string | null = "/me/playlists?limit=50";
  while (next) {
    const page: any = await spotifyApi(token, next);
    playlists.push(...(page?.items || []).filter(Boolean));
    next = page?.next || null;
  }
  for (const pl of playlists) {
    onStage(`Spotify: ${pl.name}…`);
    const owned = pl.owner?.id === me?.id || pl.collaborative;
    try {
      const col = owned
        ? { id: `spotify:playlist:${pl.id}`, service: "spotify" as const, kind: "playlist" as const, name: pl.name, tracks: await spotifyPlaylistItems(token, pl.id) }
        : await spotifyEmbed("playlist", pl.id);
      if (col.tracks.length) out.push({ ...col, name: pl.name || col.name });
    } catch {
      // skip playlists Spotify refuses (deleted, region-locked, editorial)
    }
  }
  return out;
}

// ───────────────────────── Yandex Music ─────────────────────────

function yandexHeaders(): Record<string, string> {
  const token = readTokens().yandex?.accessToken;
  return {
    "X-Yandex-Music-Client": "YandexMusicAndroid/24023621",
    "Accept-Language": "ru",
    ...(token ? { Authorization: `OAuth ${token}` } : {}),
  };
}

async function yandexApi(pathname: string, init?: { method?: string; form?: Record<string, string> }) {
  try {
    if (init?.method === "POST") {
      const res = await fetch(`${YANDEX_API}${pathname}`, {
        method: "POST",
        headers: { ...yandexHeaders(), "Content-Type": "application/x-www-form-urlencoded", "User-Agent": UA },
        body: new URLSearchParams(init.form || {}).toString(),
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) throw new ImportError(data?.error?.name || `HTTP ${res.status}`);
      return data.result;
    }
    const data = await getJson(`${YANDEX_API}${pathname}`, yandexHeaders());
    return data.result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/legal/i.test(msg)) {
      throw new ImportError("Яндекс Музыка недоступна из вашего региона. Попробуйте импорт из файла или списка.");
    }
    throw err;
  }
}

function yandexTrack(t: any): ImportedTrack | null {
  if (!t) return null;
  const artists = (t.artists || []).map((a: any) => a?.name).filter(Boolean).join(", ");
  const title = t.version ? `${t.title} (${t.version})` : t.title;
  return track(title, artists, t.albums?.[0]?.title, (t.durationMs || 0) / 1000);
}

async function yandexLink(url: URL): Promise<ImportedCollection> {
  const p = url.pathname;
  let m = p.match(/\/users\/([^/]+)\/playlists\/(\d+)/);
  if (m) {
    const r = await yandexApi(`/users/${encodeURIComponent(m[1])}/playlists/${m[2]}`);
    return yandexPlaylistResult(r, `yandex:${m[1]}:${m[2]}`);
  }
  m = p.match(/\/playlists\/([\w-]{8,})/); // new-style link: /playlists/<uuid>
  if (m) {
    const r = await yandexApi(`/playlist/${m[1]}`);
    return yandexPlaylistResult(r, `yandex:uuid:${m[1]}`);
  }
  m = p.match(/\/album\/(\d+)\/track\/(\d+)/);
  if (m) {
    const r = await yandexApi(`/tracks/${m[2]}`);
    const t = yandexTrack(Array.isArray(r) ? r[0] : r);
    return { id: `yandex:track:${m[2]}`, service: "yandex", kind: "playlist", name: t?.title || "Яндекс трек", tracks: t ? [t] : [] };
  }
  m = p.match(/\/album\/(\d+)/);
  if (m) {
    const r = await yandexApi(`/albums/${m[1]}/with-tracks`);
    const tracks = ((r?.volumes || []) as any[][]).flat().map(yandexTrack).filter(nonNull);
    return { id: `yandex:album:${m[1]}`, service: "yandex", kind: "playlist", name: r?.title || "Яндекс альбом", tracks };
  }
  throw new ImportError("Поддерживаются ссылки Яндекс Музыки на плейлист, альбом или трек");
}

function yandexPlaylistResult(r: any, id: string): ImportedCollection {
  const tracks = (r?.tracks || []).map((it: any) => yandexTrack(it?.track ?? it)).filter(nonNull);
  if (!tracks.length && r?.trackCount) {
    throw new ImportError("Плейлист приватный: подключите аккаунт Яндекса, чтобы импортировать его");
  }
  return { id, service: "yandex", kind: "playlist", name: r?.title || "Яндекс плейлист", tracks };
}

/** Sign in on oauth.yandex.ru inside an app window and capture the token from the redirect. */
export function connectYandex(parent?: BrowserWindow | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      width: 520,
      height: 720,
      parent: parent || undefined,
      title: "Яндекс — вход",
      backgroundColor: "#0c0c10",
      autoHideMenuBar: true,
      webPreferences: { partition: YANDEX_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    let finished = false;
    const check = (target: string) => {
      const hash = target.split("#")[1];
      if (!hash || !/access_token=/.test(hash)) return;
      const token = new URLSearchParams(hash).get("access_token");
      if (!token) return;
      finished = true;
      const t = readTokens();
      t.yandex = { accessToken: token };
      writeTokens(t);
      win.close();
      resolve();
    };
    win.webContents.on("will-redirect", (_e, u) => check(u));
    win.webContents.on("did-navigate", (_e, u) => check(u));
    win.webContents.on("did-navigate-in-page", (_e, u) => check(u));
    win.on("closed", () => {
      if (!finished) reject(new ImportError("Вход в Яндекс отменён"));
    });
    void win.loadURL(
      `https://oauth.yandex.ru/authorize?response_type=token&client_id=${YANDEX_OAUTH_CLIENT_ID}`,
      { userAgent: UA }
    );
  });
}

export async function loadYandexAccount(onStage: (text: string) => void): Promise<ImportedCollection[]> {
  if (!readTokens().yandex?.accessToken) throw new ImportError("Сначала подключите аккаунт Яндекса");
  const status = await yandexApi("/account/status");
  const uid = status?.account?.uid;
  if (!uid) throw new ImportError("Токен Яндекса устарел — подключите аккаунт заново");

  onStage("Яндекс: «Мне нравится»…");
  const likes = await yandexApi(`/users/${uid}/likes/tracks`);
  const ids: string[] = (likes?.library?.tracks || []).map((t: any) => (t.albumId ? `${t.id}:${t.albumId}` : String(t.id)));
  const liked: ImportedTrack[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = await yandexApi("/tracks", { method: "POST", form: { "track-ids": ids.slice(i, i + 100).join(","), "with-positions": "false" } });
    liked.push(...((chunk || []) as any[]).map(yandexTrack).filter(nonNull));
  }
  const out: ImportedCollection[] = [
    { id: "yandex:likes", service: "yandex", kind: "likes", name: "Яндекс — Мне нравится", tracks: liked },
  ];

  const lists: any[] = (await yandexApi(`/users/${uid}/playlists/list`)) || [];
  for (const pl of lists) {
    onStage(`Яндекс: ${pl.title}…`);
    try {
      const r = await yandexApi(`/users/${uid}/playlists/${pl.kind}`);
      const col = yandexPlaylistResult(r, `yandex:${uid}:${pl.kind}`);
      if (col.tracks.length) out.push(col);
    } catch {
      // skip
    }
  }
  return out;
}

// ───────────────────────── SoundCloud ─────────────────────────

/**
 * Sign in to SoundCloud. Uses the user's real Chrome/Edge (Google sign-in is blocked inside
 * app windows); only if no such browser is installed, falls back to an app window
 * (email/password sign-in works there, "Continue with Google" does not).
 */
export async function connectSoundcloud(parent?: BrowserWindow | null): Promise<void> {
  try {
    await loginInSystemBrowser({
      startUrl: "https://soundcloud.com/signin",
      cookieDomains: ["soundcloud.com"],
      isSignedIn: (cookies) => cookies.some((c) => c.name === "oauth_token" && c.domain.endsWith("soundcloud.com")),
      target: session.fromPartition(SOUNDCLOUD_PARTITION),
    });
  } catch (err) {
    if (err instanceof NoSystemBrowserError) return connectSoundcloudInApp(parent);
    throw new ImportError(err instanceof Error ? err.message : String(err));
  }
}

function connectSoundcloudInApp(parent?: BrowserWindow | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const ses = session.fromPartition(SOUNDCLOUD_PARTITION);
    const win = new BrowserWindow({
      width: 980,
      height: 760,
      parent: parent || undefined,
      title: "SoundCloud — вход",
      backgroundColor: "#0c0c10",
      autoHideMenuBar: true,
      webPreferences: { partition: SOUNDCLOUD_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    let finished = false;
    const poll = setInterval(async () => {
      const c = await ses.cookies.get({ name: "oauth_token" }).catch(() => []);
      if (c.length && !finished) {
        finished = true;
        clearInterval(poll);
        win.close();
        resolve();
      }
    }, 1000);
    win.on("closed", () => {
      clearInterval(poll);
      if (!finished) reject(new ImportError("Вход в SoundCloud отменён"));
    });
    void win.loadURL("https://soundcloud.com/signin", { userAgent: UA });
  });
}

export async function loadSoundcloudAccount(onStage: (text: string) => void): Promise<ImportedCollection[]> {
  const st = await accountStatus();
  if (!st.soundcloud) throw new ImportError("Сначала войдите в SoundCloud");
  onStage("SoundCloud: лайки (прокручиваю список)…");
  const likes = await soundcloudPage("https://soundcloud.com/you/likes", true);
  return [{ ...likes, id: "soundcloud:likes", kind: "likes", name: "SoundCloud — Лайки" }];
}

/**
 * Render a SoundCloud page in a hidden window (like a normal browser would) and read the
 * visible track list, scrolling until no more items load.
 */
async function soundcloudPage(url: string, likesPage: boolean): Promise<ImportedCollection> {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      partition: SOUNDCLOUD_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      offscreen: false,
    },
  });
  win.webContents.setAudioMuted(true);
  try {
    await win.loadURL(url, { userAgent: UA });
    const data = await win.webContents.executeJavaScript(`
      (async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const count = () => document.querySelectorAll('.trackList__item, .soundList__item').length;
        // wait for the list to appear (SPA)
        for (let i = 0; i < 40 && count() === 0; i++) await wait(250);
        let last = -1, stable = 0;
        const started = Date.now();
        while (stable < 4 && Date.now() - started < 120000 && count() < 5000) {
          window.scrollTo(0, document.body.scrollHeight);
          await wait(700);
          const n = count();
          if (n === last) stable++; else { stable = 0; last = n; }
        }
        const pageTitle = (document.querySelector('.soundTitle__title') || {}).textContent || document.title;
        const owner = ((document.querySelector('.soundTitle__username') || {}).textContent || '').trim();
        const setItems = [...document.querySelectorAll('.trackList__item')].map((li) => {
          const a = li.querySelector('.trackItem__trackTitle');
          const u = li.querySelector('.trackItem__username');
          return { title: a ? a.textContent.trim() : '', artist: u ? u.textContent.trim() : owner, href: a ? a.getAttribute('href') : '' };
        });
        const listItems = [...document.querySelectorAll('.soundList__item')].map((li) => {
          const a = li.querySelector('a.soundTitle__title');
          const u = li.querySelector('.soundTitle__username');
          const d = li.querySelector('meta[itemprop="duration"]');
          return {
            title: a ? a.textContent.trim() : '',
            artist: u ? u.textContent.trim() : '',
            href: a ? a.getAttribute('href') : '',
            duration: d ? d.getAttribute('content') : null,
          };
        }).filter((x) => x.href && !x.href.includes('/sets/'));
        let single = [];
        if (!setItems.length && !listItems.length) {
          const t = document.querySelector('.soundTitle__title');
          if (t) single = [{ title: t.textContent.trim(), artist: owner, href: location.pathname }];
        }
        return { pageTitle: String(pageTitle).trim(), items: setItems.length ? setItems : listItems.length ? listItems : single };
      })();
    `);
    const tracks = ((data?.items || []) as any[])
      .map((x) => track(x.title, x.artist, null, x.duration ? parseIsoDuration(x.duration) : null))
      .filter(nonNull);
    if (!tracks.length) {
      throw new ImportError(
        likesPage ? "Не удалось прочитать лайки SoundCloud — войдите в аккаунт заново" : "На странице SoundCloud не найдено треков"
      );
    }
    return {
      id: `soundcloud:${url}`,
      service: "soundcloud",
      kind: likesPage ? "likes" : "playlist",
      name: data?.pageTitle?.replace(/\s*\|\s*SoundCloud.*$/i, "") || "SoundCloud",
      tracks,
    };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
