/**
 * Pure readers for the JSON that Spotify's web player (pathfinder GraphQL) and SoundCloud's
 * site (api-v2) return. Kept free of Electron so they can be unit-tested.
 *
 * The Spotify readers walk the whole response instead of following one fixed path, so a renamed
 * wrapper field in a new web-player version does not break the import.
 */
import type { ImportedTrack } from "./importTypes";

type Json = any;

function walk(node: Json, visit: (obj: Record<string, Json>) => boolean | void, depth = 0) {
  if (!node || typeof node !== "object" || depth > 40) return;
  if (Array.isArray(node)) {
    for (const x of node) walk(x, visit, depth + 1);
    return;
  }
  if (visit(node) === false) return; // visitor took this object, don't descend
  for (const v of Object.values(node)) walk(v, visit, depth + 1);
}

function cleanTrack(title: unknown, artist: unknown, album: unknown, ms: unknown): ImportedTrack | null {
  const t = typeof title === "string" ? title.trim() : "";
  if (!t) return null;
  const durationMs = typeof ms === "number" ? ms : Number(ms) || 0;
  return {
    title: t,
    artist: typeof artist === "string" ? artist.trim() : "",
    album: typeof album === "string" && album.trim() ? album.trim() : null,
    durationSec: durationMs > 0 ? Math.round(durationMs / 1000) : null,
  };
}

// ───────────── Spotify pathfinder ─────────────

function spotifyArtists(node: Json): string {
  const items = node?.artists?.items;
  if (!Array.isArray(items)) return "";
  return items
    .map((a: Json) => a?.profile?.name)
    .filter((n: unknown) => typeof n === "string" && n)
    .join(", ");
}

/** Every track in a pathfinder response, in order (liked songs, playlist content…). */
export function pathfinderTracks(json: Json): ImportedTrack[] {
  const out: ImportedTrack[] = [];
  walk(json, (o) => {
    if (o.__typename !== "Track" || typeof o.name !== "string" || !o.artists) return;
    const t = cleanTrack(
      o.name,
      spotifyArtists(o),
      o.albumOfTrack?.name,
      o.trackDuration?.totalMilliseconds ?? o.duration?.totalMilliseconds
    );
    if (t) out.push(t);
    return false;
  });
  return out;
}

/** The totalCount of the list that holds tracks or playlists, if the response states it. */
export function pathfinderTotal(json: Json): number | null {
  let total: number | null = null;
  walk(json, (o) => {
    if (total == null && typeof o.totalCount === "number" && Array.isArray(o.items) && o.items.length) {
      total = o.totalCount;
      return false;
    }
  });
  return total;
}

/** Playlists listed in a pathfinder library response. */
export function pathfinderPlaylists(json: Json): { uri: string; name: string }[] {
  const seen = new Set<string>();
  const out: { uri: string; name: string }[] = [];
  walk(json, (o) => {
    if (o.__typename === "Playlist" && typeof o.uri === "string" && o.uri.startsWith("spotify:playlist:")) {
      if (!seen.has(o.uri) && typeof o.name === "string") {
        seen.add(o.uri);
        out.push({ uri: o.uri, name: o.name });
      }
      return false;
    }
  });
  return out;
}

const LIKED_URI = /^spotify:(user:[^:]+:)?collection(:tracks)?$/;

/**
 * Number of liked songs, from the "Liked Songs" entry of the library listing.
 * null when the listing does not say (then we have to look for the liked-songs query itself).
 */
export function pathfinderLikedCount(json: Json): number | null {
  let count: number | null = null;
  walk(json, (o) => {
    if (count != null || typeof o.uri !== "string" || !LIKED_URI.test(o.uri)) return;
    walk(o, (inner) => {
      for (const [k, v] of Object.entries(inner)) {
        if (count == null && /count$/i.test(k) && typeof v === "number") count = v;
      }
    });
    return false;
  });
  return count;
}

export interface PathfinderBody {
  operationName: string;
  variables: Record<string, Json>;
  extensions?: Json;
}

export function parsePathfinderBody(raw: string | null): PathfinderBody | null {
  if (!raw) return null;
  try {
    const b = JSON.parse(raw);
    if (typeof b?.operationName === "string" && b.variables && typeof b.variables === "object") return b;
  } catch {
    // not JSON
  }
  return null;
}

// ───────────── SoundCloud api-v2 ─────────────

/** SoundCloud track object -> ImportedTrack. Uploader titles like "Artist - Song" are split. */
export function soundcloudTrack(t: Json): ImportedTrack | null {
  if (!t || typeof t.title !== "string") return null;
  const meta = t.publisher_metadata || {};
  let title: string = t.title.trim();
  let artist: string = typeof meta.artist === "string" && meta.artist.trim() ? meta.artist.trim() : "";
  const dashed = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (artist && dashed && dashed[1].toLowerCase().includes(artist.toLowerCase())) {
    // "Skrillex & Guest - Song" with artist "Skrillex": the title already names all artists
    artist = dashed[1].trim();
    title = dashed[2].trim();
  } else if (!artist) {
    const m = dashed;
    if (m) {
      artist = m[1].trim();
      title = m[2].trim();
    } else {
      artist = typeof t.user?.username === "string" ? t.user.username : "";
    }
  }
  return cleanTrack(title, artist, meta.album_title || meta.release_title, t.full_duration || t.duration);
}

/** client_id the site uses for api-v2, taken from one of its request URLs. */
export function soundcloudClientId(url: string): string | null {
  try {
    return new URL(url).searchParams.get("client_id");
  } catch {
    return null;
  }
}
