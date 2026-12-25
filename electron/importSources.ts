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
import { loginInSystemBrowser, NoSystemBrowserError } from "./systemBrowserLogin";
import { PageCapture, replayHeaders, type CapturedRequest } from "./pageCapture";
import {
  parsePathfinderBody,
  pathfinderLikedCount,
  pathfinderPlaylists,
  pathfinderTotal,
  pathfinderTracks,
  soundcloudClientId,
  soundcloudTrack,
  type PathfinderBody,
} from "./importWebParsers";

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

async function getJson(url: string, headers: Record<string, string> = {}, init: { method?: string; body?: string } = {}): Promise<any> {
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(url, {
      method: init.method || "GET",
      body: init.body,
      headers: { "User-Agent": UA, ...headers },
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
    // Rate limited: wait as asked (short waits only), then retry a few times
    if (res.status === 429 && attempt < 4) {
      const wait = Math.min(Number(res.headers.get("retry-after")) || 2 ** attempt, 20);
      await res.body?.cancel().catch(() => {});
      await new Promise((r) => setTimeout(r, wait * 1000 + 250));
      continue;
    }
    break;
  }
  if (res.status === 429) throw new ImportError("Сервис временно ограничил запросы — попробуйте через пару минут");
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
    return [await soundcloudLink(url)];
  }
  throw new ImportError("Поддерживаются ссылки Spotify, Яндекс Музыки и SoundCloud");
}

// ───────────────────────── Spotify ─────────────────────────

type SpotifyKind = "playlist" | "album" | "track";

async function spotifyLink(kind: SpotifyKind, id: string): Promise<ImportedCollection> {
  // With a connected account, owned playlists and albums come complete from the Web API
  const token = await spotifyAccessToken().catch(() => null);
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
}

// The web player does not use api.spotify.com (that API throttles its token hard); it loads
// everything through "pathfinder" GraphQL queries. We watch the player make them once, then
// replay the same query with other offsets / playlist URIs.

const PATHFINDER = /^https:\/\/[a-z0-9.-]*spotify\.com\/pathfinder\//;
// Everything the web player loads from Spotify, minus telemetry (for the debug log)
const SPOTIFY_XHR = /^https:\/\/[a-z0-9.-]*spotify\.com\/(?!.*(gabo-receiver|\/events|\.js|\.css|\.woff))/;
const PATHFINDER_HEADERS = ["authorization", "client-token", "app-platform", "spotify-app-version", "content-type", "accept", "accept-language"];

interface PathfinderTemplate {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body: PathfinderBody;
}

/** The query of a pathfinder request: POST JSON body (v2) or GET query string (v1). */
function queryOf(r: CapturedRequest): PathfinderBody | null {
  if (!PATHFINDER.test(r.url)) return null;
  const fromBody = parsePathfinderBody(r.postData);
  if (fromBody) return fromBody;
  try {
    const p = new URL(r.url).searchParams;
    const op = p.get("operationName");
    if (!op) return null;
    return { operationName: op, variables: JSON.parse(p.get("variables") || "{}"), extensions: JSON.parse(p.get("extensions") || "null") };
  } catch {
    return null;
  }
}

function asTemplate(r: CapturedRequest): PathfinderTemplate | null {
  const body = queryOf(r);
  if (!body) return null;
  return { url: r.url, method: r.method === "GET" ? "GET" : "POST", headers: replayHeaders(r.headers, PATHFINDER_HEADERS), body };
}

function pathfinderRun(tpl: PathfinderTemplate, body: PathfinderBody): Promise<any> {
  if (tpl.method === "POST") return getJson(tpl.url, tpl.headers, { method: "POST", body: JSON.stringify(body) });
  const url = new URL(tpl.url);
  url.searchParams.set("operationName", body.operationName);
  url.searchParams.set("variables", JSON.stringify(body.variables));
  if (body.extensions) url.searchParams.set("extensions", JSON.stringify(body.extensions));
  return getJson(url.toString(), tpl.headers);
}

/** What the web player did, without tokens or cookies, for diagnosing a failed import. */
function writeSpotifyDebug(cap: PageCapture, note: string) {
  try {
    const lines = [`${new Date().toISOString()} ${note}`, `page: ${cap.currentUrl()}`];
    for (const r of cap.requests) {
      const q = queryOf(r);
      const json = responseJson(r);
      const u = new URL(r.url);
      lines.push(
        [
          r.method,
          r.status ?? "-",
          u.host + u.pathname,
          q ? `op=${q.operationName} vars=[${Object.keys(q.variables).join(",")}]${q.variables.uri ? ` uri=${q.variables.uri}` : ""}` : "",
          r.response != null ? `bytes=${r.response.length}` : "no-body",
          json ? `tracks=${pathfinderTracks(json).length} playlists=${pathfinderPlaylists(json).length} liked=${pathfinderLikedCount(json)}` : "",
          json?.errors ? `errors=${JSON.stringify(json.errors).slice(0, 200)}` : "",
        ]
          .filter(Boolean)
          .join(" ")
      );
    }
    fs.writeFileSync(path.join(app.getPath("userData"), "import-debug.log"), lines.join("\n"));
  } catch {
    // diagnostics only
  }
}

function responseJson(r: CapturedRequest): any {
  try {
    return r.response ? JSON.parse(r.response) : null;
  } catch {
    return null;
  }
}

/** Run a captured query again for every page (offset/limit) and collect the tracks. */
async function pathfinderAllTracks(tpl: PathfinderTemplate, vars: Record<string, unknown>, pageSize: number) {
  const out: ImportedTrack[] = [];
  for (let offset = 0; offset < 10_000; offset += pageSize) {
    const body = { ...tpl.body, variables: { ...tpl.body.variables, ...vars, offset, limit: pageSize } };
    const json = await pathfinderRun(tpl, body);
    const tracks = pathfinderTracks(json);
    out.push(...tracks);
    const total = pathfinderTotal(json);
    if (!tracks.length || (total != null ? offset + pageSize >= total : tracks.length < pageSize)) break;
  }
  return out;
}

async function loadSpotifyViaWebPlayer(onStage: (text: string) => void): Promise<ImportedCollection[]> {
  const ses = session.fromPartition(SPOTIFY_PARTITION);
  if (!(await ses.cookies.get({ name: "sp_dc" })).length) throw new ImportError("Сначала войдите в Spotify");

  onStage("Spotify: открываю веб-плеер…");
  const cap = await PageCapture.open(SPOTIFY_PARTITION, (u) => SPOTIFY_XHR.test(u));
  try {
    cap.goto("https://open.spotify.com/collection/tracks");
    const isQuery = (r: CapturedRequest) => r.response != null && queryOf(r) != null;
    const isPlaylistQuery = (r: CapturedRequest) => String(queryOf(r)?.variables.uri || "").startsWith("spotify:playlist:");

    // The library listing (sidebar) comes first; it also says how many liked songs there are
    const libraryReq = await cap.waitFor((reqs) => reqs.find((r) => isQuery(r) && queryOf(r)!.operationName.startsWith("library")), 30_000);
    if (!libraryReq) {
      writeSpotifyDebug(cap, "library query not found");
      const url = cap.currentUrl();
      const loggedOut =
        url.includes("accounts.spotify.com") ||
        url.includes("/login") ||
        (await cap.evaluate<boolean>(`!!document.querySelector('[data-testid="login-button"]')`).catch(() => false));
      if (loggedOut) throw new ImportError("Spotify просит войти заново — нажмите «Выйти» и войдите ещё раз");
      throw new ImportError("Веб-плеер Spotify не загрузил библиотеку (подробности в import-debug.log)");
    }
    const likedCount = pathfinderLikedCount(responseJson(libraryReq));

    // Liked songs: a query that answers with tracks and is not about one playlist.
    // The player skips it when there are no liked songs.
    const likedReq =
      likedCount === 0
        ? null
        : await cap.waitFor(
            (reqs) => reqs.find((r) => isQuery(r) && !isPlaylistQuery(r) && pathfinderTracks(responseJson(r)).length > 0),
            20_000
          );

    const out: ImportedCollection[] = [];
    if (likedReq) {
      onStage("Spotify: любимые треки…");
      const likedTpl = asTemplate(likedReq)!;
      const liked =
        "offset" in likedTpl.body.variables
          ? await pathfinderAllTracks(likedTpl, {}, 50)
          : pathfinderTracks(responseJson(likedReq));
      if (liked.length) out.push({ id: "spotify:likes", service: "spotify", kind: "likes", name: "Spotify — Любимые треки", tracks: liked });
    } else if (likedCount !== 0) {
      writeSpotifyDebug(cap, `liked songs query not found (liked count: ${likedCount ?? "unknown"})`);
    }

    // All playlists in the library (the sidebar query, paged)
    let playlists: { uri: string; name: string }[] = [];
    if (libraryReq) {
      const tpl = asTemplate(libraryReq)!;
      const seen = new Set<string>();
      const hasPaging = "offset" in tpl.body.variables;
      for (let offset = 0; offset < 2000; offset += 50) {
        const body = hasPaging ? { ...tpl.body, variables: { ...tpl.body.variables, offset, limit: 50 } } : tpl.body;
        const json = await pathfinderRun(tpl, body);
        const page = pathfinderPlaylists(json).filter((p) => !seen.has(p.uri));
        page.forEach((p) => seen.add(p.uri));
        playlists.push(...page);
        const total = pathfinderTotal(json);
        if (!hasPaging || !page.length || (total != null && offset + 50 >= total)) break;
      }
    }
    playlists = playlists.slice(0, 300);
    if (!playlists.length) {
      if (!out.length) throw new ImportError("В вашей библиотеке Spotify нет любимых треков и плейлистов");
      return out;
    }

    // The playlist-content query: often already seen while the page loaded; otherwise open one
    const pagedPlaylistQuery = (r: CapturedRequest) =>
      isQuery(r) && isPlaylistQuery(r) && "offset" in queryOf(r)!.variables && pathfinderTracks(responseJson(r)).length > 0;
    let playlistReq =
      cap.requests.find((r) => pagedPlaylistQuery(r) && /contents/i.test(queryOf(r)!.operationName)) ||
      cap.requests.find(pagedPlaylistQuery) ||
      null;
    if (!playlistReq) {
      cap.goto(`https://open.spotify.com/playlist/${playlists[0].uri.split(":").pop()}`);
      playlistReq = await cap.waitFor((reqs) => reqs.find(pagedPlaylistQuery), 25_000);
    }
    if (!playlistReq) {
      // Fall back to the public embed (first 100 tracks) for each playlist
      for (const pl of playlists) {
        onStage(`Spotify: ${pl.name}…`);
        const col = await spotifyEmbed("playlist", pl.uri.split(":").pop()!).catch(() => null);
        if (col?.tracks.length) out.push({ ...col, name: pl.name });
      }
      return out;
    }
    const plTpl = asTemplate(playlistReq)!;
    for (const pl of playlists) {
      onStage(`Spotify: ${pl.name}…`);
      try {
        const tracks = await pathfinderAllTracks(plTpl, { uri: pl.uri }, 100);
        if (tracks.length) {
          out.push({ id: `spotify:playlist:${pl.uri.split(":").pop()}`, service: "spotify", kind: "playlist", name: pl.name, tracks });
        }
      } catch {
        // skip playlists Spotify refuses
      }
    }
    return out;
  } finally {
    cap.close();
  }
}

export async function loadSpotifyAccount(onStage: (text: string) => void): Promise<ImportedCollection[]> {
  // Signed in through the browser (no developer app): read the library the way the web player does
  const token = await spotifyAccessToken().catch(() => null);
  if (!token) return loadSpotifyViaWebPlayer(onStage);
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
  onStage("SoundCloud: открываю ваши лайки…");
  const ctx = await soundcloudContext("https://soundcloud.com/you/likes", true);
  let likesUrl = ctx.likesUrl;
  if (!likesUrl && ctx.auth) {
    const me = await soundcloudApi("https://api-v2.soundcloud.com/me", ctx);
    if (me?.id) likesUrl = `https://api-v2.soundcloud.com/users/${me.id}/likes`;
  }
  if (!likesUrl) throw new ImportError("SoundCloud не пустил к лайкам — нажмите «Выйти» и войдите ещё раз");
  onStage("SoundCloud: лайки…");
  const tracks = await soundcloudLikes(likesUrl, ctx);
  return [{ id: "soundcloud:likes", service: "soundcloud", kind: "likes", name: "SoundCloud — Лайки", tracks }];
}

// ── SoundCloud api-v2 ──
// The site loads everything from api-v2 with a public client_id baked into its scripts. We open
// the page in a hidden window, note the client_id (and, when signed in, the OAuth header) from
// its own requests, then page through the same endpoints.

const SC_API = /^https:\/\/api-v2\.soundcloud\.com\//;
const SC_LIKES = /^https:\/\/api-v2\.soundcloud\.com\/users\/\d+\/(track_)?likes(\?|$)/;

interface ScContext {
  clientId: string;
  auth: string | null;
  likesUrl: string | null;
}

async function soundcloudContext(pageUrl: string, wantLikes: boolean): Promise<ScContext> {
  const cap = await PageCapture.open(SOUNDCLOUD_PARTITION, (u) => SC_API.test(u));
  try {
    cap.goto(pageUrl);
    const likes = wantLikes ? await cap.waitFor((reqs) => reqs.find((r) => SC_LIKES.test(r.url)), 25_000) : null;
    const any = likes || (await cap.waitFor((reqs) => reqs.find((r) => soundcloudClientId(r.url)), 20_000));
    const clientId = any ? soundcloudClientId(any.url) : null;
    if (!clientId) throw new ImportError("SoundCloud не ответил — проверьте интернет и попробуйте ещё раз");
    let auth: string | null = null;
    for (const r of cap.requests) {
      const h = Object.entries(r.headers).find(([k]) => k.toLowerCase() === "authorization");
      if (h && h[1].startsWith("OAuth ")) auth = h[1];
    }
    return { clientId, auth, likesUrl: likes?.url ?? null };
  } finally {
    cap.close();
  }
}

function soundcloudApi(rawUrl: string, ctx: ScContext): Promise<any> {
  const url = new URL(rawUrl);
  url.searchParams.set("client_id", ctx.clientId);
  return getJson(url.toString(), ctx.auth ? { Authorization: ctx.auth } : {});
}

async function soundcloudLikes(firstUrl: string, ctx: ScContext): Promise<ImportedTrack[]> {
  const first = new URL(firstUrl);
  first.searchParams.set("limit", "200");
  first.searchParams.set("linked_partitioning", "1");
  first.searchParams.delete("offset");
  const out: ImportedTrack[] = [];
  let next: string | null = first.toString();
  for (let page = 0; next && page < 100 && out.length < 10_000; page++) {
    const data: any = await soundcloudApi(next, ctx);
    for (const it of data?.collection || []) {
      const t = it?.track ? soundcloudTrack(it.track) : null; // liked playlists are skipped
      if (t) out.push(t);
    }
    next = typeof data?.next_href === "string" && data.next_href ? data.next_href : null;
  }
  return out;
}

/** A playlist's tracks; SoundCloud sends only ids for most of them, fetched in batches. */
async function soundcloudPlaylistTracks(pl: any, ctx: ScContext): Promise<ImportedTrack[]> {
  const items: any[] = Array.isArray(pl?.tracks) ? pl.tracks : [];
  const missing = items.filter((t) => typeof t?.title !== "string" && t?.id).map((t) => t.id);
  const full = new Map<number, any>();
  for (let i = 0; i < missing.length; i += 50) {
    const batch = await soundcloudApi(
      `https://api-v2.soundcloud.com/tracks?ids=${missing.slice(i, i + 50).join(",")}`,
      ctx
    ).catch(() => []);
    for (const t of Array.isArray(batch) ? batch : []) full.set(t.id, t);
  }
  return items.map((t) => soundcloudTrack(typeof t?.title === "string" ? t : full.get(t?.id))).filter(nonNull);
}

/** Set, track, profile or likes link. A bare profile link means that person's likes. */
async function soundcloudLink(url: URL): Promise<ImportedCollection> {
  const parts = url.pathname.split("/").filter(Boolean);
  const isProfile = url.hostname !== "on.soundcloud.com" && parts.length === 1;
  const isLikes = parts[parts.length - 1] === "likes";

  if (isProfile || isLikes) {
    const user = parts[0];
    const ctx = await soundcloudContext(`https://soundcloud.com/${user}/likes`, true);
    let likesUrl = ctx.likesUrl;
    if (!likesUrl) {
      const u = await soundcloudApi(
        `https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(`https://soundcloud.com/${user}`)}`,
        ctx
      );
      if (u?.kind !== "user" || !u.id) throw new ImportError("Профиль SoundCloud не найден");
      likesUrl = `https://api-v2.soundcloud.com/users/${u.id}/likes`;
    }
    const tracks = await soundcloudLikes(likesUrl, ctx);
    if (!tracks.length) throw new ImportError("У этого профиля нет открытых лайков");
    return { id: `soundcloud:likes:${user}`, service: "soundcloud", kind: "likes", name: `SoundCloud — лайки ${user}`, tracks };
  }

  const ctx = await soundcloudContext(url.toString(), false);
  const item = await soundcloudApi(`https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(url.toString())}`, ctx).catch(
    (err) => {
      if (String(err?.message).includes("404")) throw new ImportError("Такой страницы на SoundCloud нет — проверьте ссылку");
      throw err;
    }
  );
  if (item?.kind === "playlist" || item?.kind === "system-playlist") {
    const tracks = await soundcloudPlaylistTracks(item, ctx);
    if (!tracks.length) throw new ImportError("В этом плейлисте SoundCloud нет доступных треков");
    return { id: `soundcloud:playlist:${item.id}`, service: "soundcloud", kind: "playlist", name: item.title || "SoundCloud", tracks };
  }
  if (item?.kind === "track") {
    const t = soundcloudTrack(item);
    if (t) return { id: `soundcloud:track:${item.id}`, service: "soundcloud", kind: "playlist", name: item.title, tracks: [t] };
  }
  throw new ImportError("Поддерживаются ссылки SoundCloud на сет, трек, профиль или лайки");
}
