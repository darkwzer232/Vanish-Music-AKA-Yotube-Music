import crypto from "node:crypto";
import type { Session } from "electron";
import type {
  AccountInfo,
  CollectionDetail,
  CustomPlaylist,
  HomeShelf,
  SearchResponse,
  ShelfItem,
  Track,
} from "./types";
import { nowUnix } from "./storage";

const YTM_BASE = "https://music.youtube.com/youtubei/v1";
const CLIENT_VERSION = "1.20261118.01.00";

export class InnertubeService {
  private ytmSession: Session;
  private cleanUa: string;

  constructor(ytmSession: Session, cleanUa: string) {
    this.ytmSession = ytmSession;
    this.cleanUa = cleanUa;
  }

  private async buildAuthHeaders(): Promise<{
    cookieHeader: string;
    authHeader: string | null;
    hasAuth: boolean;
  }> {
    const cookies = await this.ytmSession.cookies.get({ url: "https://music.youtube.com" });
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    const sapisid = cookies.find((c) => c.name === "SAPISID")?.value || null;
    const sapisid1p = cookies.find((c) => c.name === "__Secure-1PAPISID")?.value || null;
    const sapisid3p = cookies.find((c) => c.name === "__Secure-3PAPISID")?.value || null;

    const primary = sapisid || sapisid3p || sapisid1p;
    if (!primary) {
      return { cookieHeader, authHeader: null, hasAuth: false };
    }

    const ts = Math.floor(Date.now() / 1000);
    const origin = "https://music.youtube.com";
    const makeHash = (key: string) =>
      crypto.createHash("sha1").update(`${ts} ${key} ${origin}`).digest("hex");

    const parts: string[] = [`SAPISIDHASH ${ts}_${makeHash(primary)}`];
    if (sapisid1p) parts.push(`SAPISID1PHASH ${ts}_${makeHash(sapisid1p)}`);
    if (sapisid3p) parts.push(`SAPISID3PHASH ${ts}_${makeHash(sapisid3p)}`);

    return {
      cookieHeader,
      authHeader: parts.join(" "),
      hasAuth: true,
    };
  }

  private context(lang: string) {
    const isEn = lang === "en";
    return {
      client: {
        clientName: "WEB_REMIX",
        clientVersion: CLIENT_VERSION,
        hl: isEn ? "en" : "ru",
        gl: isEn ? "US" : "RU",
        platform: "DESKTOP",
      },
    };
  }

  private async postJson(endpoint: string, payload: Record<string, unknown>, lang: string) {
    const { cookieHeader, authHeader } = await this.buildAuthHeaders();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": this.cleanUa,
      Origin: "https://music.youtube.com",
      Referer: "https://music.youtube.com/",
      "X-Origin": "https://music.youtube.com",
      "X-YouTube-Client-Name": "67",
      "X-YouTube-Client-Version": CLIENT_VERSION,
      "Accept-Language": lang === "en" ? "en-US,en;q=0.9" : "ru-RU,ru;q=0.9,en-US;q=0.8",
    };
    if (cookieHeader) headers.Cookie = cookieHeader;
    if (authHeader) {
      headers.Authorization = authHeader;
      headers["X-Goog-AuthUser"] = "0";
    }

    const res = await fetch(`${YTM_BASE}/${endpoint}?prettyPrint=false`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        context: this.context(lang),
        ...payload,
      }),
      // Without a timeout a stalled connection left Home/Search spinners running forever
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      throw new Error(`YouTube Music returned HTTP ${res.status}`);
    }
    return (await res.json()) as any;
  }

  async checkAuthStatus(lang: string): Promise<AccountInfo> {
    const { hasAuth } = await this.buildAuthHeaders();
    if (!hasAuth) {
      return { loggedIn: false, accountName: null, accountAvatar: null };
    }
    try {
      const raw = await this.postJson("account/account_menu", { deviceTheme: "DEVICE_THEME_DARK" }, lang);
      const header = findFirstKey(raw, "activeAccountHeaderRenderer");
      const name = header ? runsText(header.accountName) : null;
      const thumbs = header?.accountPhoto?.thumbnails;
      const avatar =
        Array.isArray(thumbs) && thumbs.length
          ? upgradeThumbnail(thumbs[thumbs.length - 1].url || "")
          : null;
      return {
        loggedIn: true,
        accountName: name || "Google Account",
        accountAvatar: avatar,
      };
    } catch {
      return { loggedIn: true, accountName: "Google Account", accountAvatar: null };
    }
  }

  async fetchHome(lang: string, params?: string): Promise<HomeShelf[]> {
    const payload: Record<string, unknown> = { browseId: "FEmusic_home" };
    if (params) payload.params = params;
    const raw = await this.postJson("browse", payload, lang);
    const shelves = parseHomeShelves(raw);

    if (shelves.length < 2 && !params) {
      try {
        const exploreRaw = await this.postJson("browse", { browseId: "FEmusic_explore" }, lang);
        for (const sh of parseHomeShelves(exploreRaw)) {
          if (!shelves.some((s) => s.title === sh.title)) {
            shelves.push(sh);
          }
        }
      } catch {
        // ignore explore fallback error
      }
    }

    return shelves;
  }

  async search(query: string, lang: string): Promise<SearchResponse> {
    const raw = await this.postJson("search", { query }, lang);
    return parseSearchResponse(query, raw);
  }

  async fetchCollection(browseId: string, kind: string, lang: string): Promise<CollectionDetail> {
    const cleanId = browseId.trim();
    const normalized =
      kind === "playlist" &&
      !cleanId.startsWith("VL") &&
      !cleanId.startsWith("MP") &&
      !cleanId.startsWith("FE")
        ? `VL${cleanId}`
        : cleanId;

    let detail: CollectionDetail | null = null;
    try {
      const raw = await this.postJson("browse", { browseId: normalized }, lang);
      detail = parseCollectionDetail(cleanId, kind, raw);
    } catch {
      detail = null;
    }

    // Fallback for dynamic YouTube Music Mixes / Radios (RDTMAK..., RDAMPL..., RDCLAK...) when browse yields 0 tracks
    if (kind === "playlist" && (!detail || detail.tracks.length === 0)) {
      const playlistId = cleanId.startsWith("VL") ? cleanId.slice(2) : cleanId;
      try {
        const nextRaw = await this.postJson(
          "next",
          {
            playlistId,
            isAudioOnly: true,
            enablePersistentPlaylistPanel: true,
          },
          lang
        );
        const mixTracks = parseNextTracks(nextRaw);
        if (mixTracks.length > 0) {
          return {
            id: cleanId,
            kind: "playlist",
            title: detail?.title && detail.title !== "Collection" ? detail.title : "Playlist Mix",
            subtitle: detail?.subtitle || `${mixTracks.length} треков`,
            description: detail?.description || null,
            thumbnail: detail?.thumbnail || mixTracks[0]?.thumbnail || "",
            tracks: mixTracks,
            related: detail?.related || [],
          };
        }
      } catch {
        // ignore fallback error
      }
    }

    if (!detail) {
      throw new Error("Could not load playlist from YouTube Music");
    }
    return detail;
  }

  async fetchRadioMix(videoId: string, lang: string): Promise<Track[]> {
    const raw = await this.postJson(
      "next",
      {
        videoId,
        playlistId: `RDAMVM${videoId}`,
        isAudioOnly: true,
        enablePersistentPlaylistPanel: true,
      },
      lang
    );
    return parseNextTracks(raw);
  }

  async fetchSyncedPlaylists(lang: string): Promise<CustomPlaylist[]> {
    const { hasAuth } = await this.buildAuthHeaders();
    if (!hasAuth) {
      throw new Error("Sign in with Google first to sync YouTube Music playlists");
    }

    const raw = await this.postJson("browse", { browseId: "FEmusic_liked_playlists" }, lang);
    const seen = new Set<string>();
    const out: CustomPlaylist[] = [];

    const addItem = (item: ShelfItem) => {
      const bid = item.browseId || item.playlistId || item.id;
      if (!bid || seen.has(bid)) return;
      seen.add(bid);
      out.push({
        id: `ytm_${bid}`,
        name: item.title,
        description: item.subtitle,
        cover: item.thumbnail || null,
        tracks: [],
        isYtmSynced: true,
        browseId: bid,
        createdAt: nowUnix(),
      });
    };

    for (const shelf of parseHomeShelves(raw)) {
      for (const item of shelf.items) addItem(item);
    }
    const twoRow: ShelfItem[] = [];
    collectTwoRowItems(raw, twoRow);
    for (const item of twoRow) addItem(item);

    return out;
  }

  async setLikeStatus(videoId: string, liked: boolean, lang: string): Promise<void> {
    const { hasAuth } = await this.buildAuthHeaders();
    if (!hasAuth) return;
    try {
      await this.postJson(
        liked ? "like/like" : "like/removelike",
        { target: { videoId } },
        lang
      );
    } catch {
      // non-fatal sync error
    }
  }
}

export function upgradeThumbnail(url: string): string {
  if (!url) return "";
  const clean = url.startsWith("//") ? `https:${url}` : url;
  if (clean.includes("googleusercontent.com")) {
    const idx = clean.lastIndexOf("=");
    if (idx > 0) return `${clean.slice(0, idx)}=w544-h544-l90-rj`;
  }
  return clean;
}

function runsText(val: any): string {
  if (!val) return "";
  if (typeof val.simpleText === "string") return val.simpleText;
  if (Array.isArray(val.runs)) {
    return val.runs.map((r: any) => r?.text || "").join("");
  }
  return "";
}

function bestThumbnail(val: any): string {
  const arr =
    val?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    val?.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    val?.foregroundThumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    val?.thumbnail?.thumbnails ||
    val?.thumbnails;
  if (Array.isArray(arr) && arr.length > 0) {
    return upgradeThumbnail(arr[arr.length - 1]?.url || "");
  }
  return "";
}

function parseDurationStr(str: string): number {
  const parts = str.trim().split(":").map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function findFirstKey(node: any, target: string): any {
  if (!node || typeof node !== "object") return null;
  if (target in node) return node[target];
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findFirstKey(item, target);
      if (found) return found;
    }
    return null;
  }
  for (const val of Object.values(node)) {
    const found = findFirstKey(val, target);
    if (found) return found;
  }
  return null;
}

function parseResponsiveItem(item: any): ShelfItem | null {
  const r = item?.musicResponsiveListItemRenderer || item;
  if (r?.musicItemRendererDisplayPolicy === "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT") {
    return null;
  }
  const flex = r?.flexColumns;
  if (!Array.isArray(flex) || flex.length === 0) return null;

  const title = runsText(flex[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
  if (!title) return null;

  const col1Runs: any[] = flex[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  let artist = "";
  let artistId: string | null = null;
  let album: string | null = null;
  let albumId: string | null = null;
  let year: string | null = null;
  let durationSec = 0;
  const subParts: string[] = [];

  for (const run of col1Runs) {
    const text = (run?.text || "").trim();
    if (!text || text === "•" || text === "·" || text === "," || text === "&") continue;
    subParts.push(text);
    const bid: string | undefined = run?.navigationEndpoint?.browseEndpoint?.browseId;
    const ptype: string =
      run?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs
        ?.browseEndpointContextMusicConfig?.pageType || "";

    if (ptype === "MUSIC_PAGE_TYPE_ARTIST" || (bid && bid.startsWith("UC"))) {
      if (!artist) {
        artist = text;
        artistId = bid || null;
      }
    } else if (ptype === "MUSIC_PAGE_TYPE_ALBUM" || (bid && bid.startsWith("MPRE"))) {
      album = text;
      albumId = bid || null;
    } else if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(text)) {
      durationSec = parseDurationStr(text);
    } else if (/^\d{4}$/.test(text)) {
      year = text;
    }
  }

  if (durationSec === 0 && Array.isArray(r?.fixedColumns)) {
    for (const fc of r.fixedColumns) {
      const txt = runsText(fc?.musicResponsiveListItemFixedColumnRenderer?.text);
      if (txt.includes(":")) durationSec = parseDurationStr(txt);
    }
  }

  if (!artist) {
    const skip = new Set(["song", "video", "трек", "композиция", "видео", "сингл", "single"]);
    artist = subParts.find((p) => !skip.has(p.toLowerCase()) && !p.includes(":")) || "YouTube Music";
  }

  const videoId: string | undefined =
    r?.playlistItemData?.videoId ||
    r?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
      ?.playNavigationEndpoint?.watchEndpoint?.videoId ||
    flex[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.navigationEndpoint
      ?.watchEndpoint?.videoId;

  const browseId: string | undefined = r?.navigationEndpoint?.browseEndpoint?.browseId;
  const pageType: string =
    r?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs
      ?.browseEndpointContextMusicConfig?.pageType || "";

  const thumbnail = bestThumbnail(r);
  const subtitle = subParts.join(" · ");

  if (videoId) {
    const track: Track = {
      id: videoId,
      title,
      artist,
      artistId,
      album,
      albumId,
      year,
      durationSec,
      thumbnail,
    };
    return {
      id: videoId,
      itemType: "track",
      title,
      subtitle,
      thumbnail,
      track,
      browseId: null,
      playlistId: null,
    };
  }

  if (browseId) {
    const itemType =
      pageType === "MUSIC_PAGE_TYPE_ARTIST" || browseId.startsWith("UC")
        ? "artist"
        : pageType === "MUSIC_PAGE_TYPE_ALBUM" || browseId.startsWith("MPRE")
          ? "album"
          : "playlist";
    return {
      id: browseId,
      itemType,
      title,
      subtitle,
      thumbnail,
      track: null,
      browseId,
      playlistId: itemType === "playlist" ? browseId : null,
    };
  }

  return null;
}

function parseTwoRowItem(item: any): ShelfItem | null {
  const r = item?.musicTwoRowItemRenderer || item;
  const title = runsText(r?.title);
  if (!title) return null;

  const subtitle = runsText(r?.subtitle);
  const thumbnail = bestThumbnail(r);
  const videoId: string | undefined = r?.navigationEndpoint?.watchEndpoint?.videoId;
  const watchPlaylistId: string | undefined = r?.navigationEndpoint?.watchEndpoint?.playlistId;
  const browseId: string | undefined = r?.navigationEndpoint?.browseEndpoint?.browseId;
  const playlistId: string | undefined =
    r?.navigationEndpoint?.watchPlaylistEndpoint?.playlistId ||
    r?.thumbnailOverlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
      ?.playNavigationEndpoint?.watchPlaylistEndpoint?.playlistId ||
    watchPlaylistId;
  const pageType: string =
    r?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs
      ?.browseEndpointContextMusicConfig?.pageType || "";

  // If the card explicitly navigates to a playlist/album/artist browse page or a watchPlaylist Mix, keep it as a collection!
  const isCollectionMix =
    Boolean(browseId) ||
    Boolean(
      !videoId && playlistId
    ) ||
    Boolean(
      watchPlaylistId &&
        (watchPlaylistId.startsWith("RDCLAK") ||
          watchPlaylistId.startsWith("RDTMAK") ||
          watchPlaylistId.startsWith("RDAMPL") ||
          watchPlaylistId.startsWith("PL") ||
          watchPlaylistId.startsWith("OLAK"))
    );

  if (videoId && !isCollectionMix) {
    const artist = subtitle.split(/[•·]/)[0]?.trim() || "YouTube Music";
    const track: Track = {
      id: videoId,
      title,
      artist,
      durationSec: 0,
      thumbnail,
    };
    return {
      id: videoId,
      itemType: "track",
      title,
      subtitle,
      thumbnail,
      track,
      playlistId: playlistId || null,
    };
  }

  const bid = browseId || playlistId;
  if (bid) {
    const itemType =
      pageType === "MUSIC_PAGE_TYPE_ARTIST" || bid.startsWith("UC")
        ? "artist"
        : pageType === "MUSIC_PAGE_TYPE_ALBUM" || bid.startsWith("MPRE")
          ? "album"
          : "playlist";
    return {
      id: bid,
      itemType,
      title,
      subtitle,
      thumbnail,
      track: null,
      browseId: bid,
      playlistId: playlistId || null,
    };
  }

  return null;
}

function parseHomeShelves(raw: any): HomeShelf[] {
  const shelves: HomeShelf[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n);
      return;
    }

    if (node.musicCarouselShelfRenderer) {
      const c = node.musicCarouselShelfRenderer;
      const title = runsText(c?.header?.musicCarouselShelfBasicHeaderRenderer?.title);
      const subtitle =
        runsText(c?.header?.musicCarouselShelfBasicHeaderRenderer?.strapline) || null;
      const items: ShelfItem[] = [];
      for (const entry of c?.contents || []) {
        const parsed = entry.musicResponsiveListItemRenderer
          ? parseResponsiveItem(entry)
          : entry.musicTwoRowItemRenderer
            ? parseTwoRowItem(entry)
            : null;
        if (parsed) items.push(parsed);
      }
      if (title && items.length > 0) {
        const allTracks = items.every((i) => Boolean(i.track));
        const layout =
          allTracks && items.length >= 4
            ? "compact-grid"
            : items.some((i) => i.itemType === "playlist" || i.itemType === "album")
              ? "playlist-row"
              : "square-row";
        shelves.push({ id: `shelf_${shelves.length}`, title, subtitle, layout, items });
      }
      return;
    }

    if (node.musicShelfRenderer) {
      const sh = node.musicShelfRenderer;
      const title = runsText(sh?.title);
      const items: ShelfItem[] = [];
      for (const entry of sh?.contents || []) {
        const parsed = parseResponsiveItem(entry);
        if (parsed) items.push(parsed);
      }
      if (title && items.length > 0) {
        shelves.push({
          id: `shelf_${shelves.length}`,
          title,
          subtitle: null,
          layout: "compact-grid",
          items,
        });
      }
      return;
    }

    for (const v of Object.values(node)) walk(v);
  };

  walk(raw);
  return shelves;
}

function collectTwoRowItems(node: any, out: ShelfItem[]) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const n of node) collectTwoRowItems(n, out);
    return;
  }
  if (node.musicTwoRowItemRenderer) {
    const it = parseTwoRowItem(node);
    if (it) out.push(it);
    return;
  }
  for (const v of Object.values(node)) collectTwoRowItems(v, out);
}

function collectResponsiveItems(node: any, out: ShelfItem[]) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const n of node) collectResponsiveItems(n, out);
    return;
  }
  if (node.musicResponsiveListItemRenderer) {
    const it = parseResponsiveItem(node);
    if (it) out.push(it);
    return;
  }
  if (node.musicCardShelfRenderer) {
    const c = node.musicCardShelfRenderer;
    const title = runsText(c?.title);
    const subtitle = runsText(c?.subtitle);
    const thumb = bestThumbnail(c);
    const vid = c?.title?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId;
    const bid = c?.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId;
    if (title && vid) {
      const artist = subtitle.split(/[•·]/)[1]?.trim() || subtitle.split(/[•·]/)[0]?.trim() || "YouTube Music";
      out.push({
        id: vid,
        itemType: "track",
        title,
        subtitle,
        thumbnail: thumb,
        track: { id: vid, title, artist, durationSec: 0, thumbnail: thumb },
      });
    } else if (title && bid) {
      const kind = bid.startsWith("UC") ? "artist" : bid.startsWith("MPRE") ? "album" : "playlist";
      out.push({ id: bid, itemType: kind, title, subtitle, thumbnail: thumb, browseId: bid });
    }
  }
  for (const v of Object.values(node)) collectResponsiveItems(v, out);
}

function parseSearchResponse(query: string, raw: any): SearchResponse {
  const resp: SearchResponse = { query, tracks: [], artists: [], albums: [], playlists: [] };
  const found: ShelfItem[] = [];
  collectResponsiveItems(raw, found);

  for (const it of found) {
    if (it.itemType === "track" && it.track) {
      if (!resp.tracks.some((t) => t.id === it.track!.id)) resp.tracks.push(it.track);
    } else if (it.itemType === "artist") {
      if (!resp.artists.some((x) => x.id === it.id)) resp.artists.push(it);
    } else if (it.itemType === "album") {
      if (!resp.albums.some((x) => x.id === it.id)) resp.albums.push(it);
    } else if (it.itemType === "playlist") {
      if (!resp.playlists.some((x) => x.id === it.id)) resp.playlists.push(it);
    }
  }
  return resp;
}

function parseCollectionDetail(id: string, kind: string, raw: any): CollectionDetail {
  const header =
    raw?.header?.musicImmersiveHeaderRenderer ||
    raw?.header?.musicDetailHeaderRenderer ||
    raw?.header?.musicVisualHeaderRenderer ||
    findFirstKey(raw, "musicResponsiveHeaderRenderer");

  const title = runsText(header?.title) || "Collection";
  const subtitle = runsText(header?.subtitle || header?.straplineTextOne);
  const description =
    runsText(header?.description || header?.description?.musicDescriptionShelfRenderer?.description) ||
    null;
  const thumbnail = bestThumbnail(header);

  // Extract ONLY the primary tracklist shelf so "Suggested songs / Related" tracks are NEVER mixed into the playlist!
  const items: ShelfItem[] = [];
  const playlistShelf = findFirstKey(raw, "musicPlaylistShelfRenderer");
  if (playlistShelf && Array.isArray(playlistShelf.contents)) {
    for (const entry of playlistShelf.contents) {
      const parsed = parseResponsiveItem(entry);
      if (parsed) items.push(parsed);
    }
  } else {
    const primarySectionList =
      raw?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer?.contents ||
      raw?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents ||
      null;

    if (Array.isArray(primarySectionList)) {
      // Take the first musicShelfRenderer (album tracklist or artist top songs) only
      const primaryShelf = primarySectionList.find((sec: any) => sec?.musicShelfRenderer)?.musicShelfRenderer;
      if (primaryShelf && Array.isArray(primaryShelf.contents)) {
        for (const entry of primaryShelf.contents) {
          const parsed = parseResponsiveItem(entry);
          if (parsed) items.push(parsed);
        }
      }
    }

    if (items.length === 0) {
      collectResponsiveItems(raw, items);
    }
  }

  const tracks: Track[] = [];
  for (const it of items) {
    if (it.track && !tracks.some((t) => t.id === it.track!.id)) {
      tracks.push({
        ...it.track,
        thumbnail: it.track.thumbnail || thumbnail,
        artist: it.track.artist === "YouTube Music" && kind === "artist" ? title : it.track.artist,
      });
    }
  }

  const related: ShelfItem[] = [];
  for (const sh of parseHomeShelves(raw)) {
    for (const it of sh.items) {
      if (it.itemType !== "track" && !related.some((x) => x.id === it.id)) {
        related.push(it);
      }
    }
  }

  return { id, kind, title, subtitle, description, thumbnail, tracks, related };
}

function parseNextTracks(raw: any): Track[] {
  const out: Track[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n);
      return;
    }
    if (node.playlistPanelVideoRenderer) {
      const r = node.playlistPanelVideoRenderer;
      const vid = r.videoId;
      const title = runsText(r.title);
      if (vid && title && !out.some((t) => t.id === vid)) {
        const byline = runsText(r.shortBylineText || r.longBylineText);
        const artist = byline.split(/[•·]/)[0]?.trim() || "YouTube Music";
        const dur = parseDurationStr(runsText(r.lengthText));
        const thumb = bestThumbnail(r);
        out.push({ id: vid, title, artist, durationSec: dur, thumbnail: thumb });
      }
      return;
    }
    for (const v of Object.values(node)) walk(v);
  };
  walk(raw);
  return out;
}
