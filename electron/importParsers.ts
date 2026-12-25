/**
 * Pure parsers for playlist / liked-songs exports. No Electron or network access here,
 * so everything is unit-tested in tests/importParsers.test.ts.
 *
 * Supported inputs:
 *  - Spotify account data export: YourLibrary.json, Playlist*.json
 *  - Exportify / generic CSV (comma, semicolon or tab separated, any column order)
 *  - Generic JSON arrays of { title|name|track, artist|artists }
 *  - M3U / M3U8 playlists
 *  - Plain text, one song per line: "Artist - Title", "Artist — Title", "Artist: Title", "1. Artist - Title 3:45"
 */
import type { ImportedCollection, ImportedTrack } from "./importTypes";

const MAX_TRACKS = 10_000;

export function parseImportFile(content: string, fileName = "import.txt"): ImportedCollection[] {
  const text = content.replace(/^﻿/, ""); // strip BOM
  const baseName = fileName.replace(/\.[^.]+$/, "").trim() || "Import";
  const trimmed = text.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const fromJson = parseJson(trimmed, baseName);
    if (fromJson) return fromJson;
  }
  if (/^#EXTM3U/i.test(trimmed) || /\.m3u8?$/i.test(fileName)) {
    return single(baseName, parseM3u(trimmed));
  }
  if (/\.csv$/i.test(fileName) || looksLikeCsv(trimmed)) {
    const rows = parseCsvTracks(trimmed);
    if (rows.length) return single(baseName, rows);
  }
  return single(baseName, parseTextList(trimmed));
}

function single(name: string, tracks: ImportedTrack[]): ImportedCollection[] {
  if (!tracks.length) return [];
  return [
    {
      id: `file:${name}`,
      service: "file",
      kind: /liked|likes|favorite|избран|нрав|yourlibrary/i.test(name) ? "likes" : "playlist",
      name,
      tracks: dedupe(tracks).slice(0, MAX_TRACKS),
    },
  ];
}

// ───────────────────────── JSON ─────────────────────────

function parseJson(text: string, baseName: string): ImportedCollection[] | null {
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const out: ImportedCollection[] = [];

  // Spotify "YourLibrary.json": { tracks: [{ artist, album, track, uri }] }
  if (data && Array.isArray(data.tracks) && data.tracks.some((t: any) => t && "track" in t && "artist" in t)) {
    const tracks = data.tracks
      .map((t: any) => mk(t.track, t.artist, t.album))
      .filter(Boolean) as ImportedTrack[];
    if (tracks.length) {
      out.push({ id: "file:spotify-likes", service: "file", kind: "likes", name: "Spotify — Liked Songs", tracks: dedupe(tracks) });
    }
  }

  // Spotify "Playlist1.json": { playlists: [{ name, items: [{ track: { trackName, artistName, albumName } }] }] }
  if (data && Array.isArray(data.playlists)) {
    data.playlists.forEach((pl: any, idx: number) => {
      const items = Array.isArray(pl?.items) ? pl.items : [];
      const tracks = items
        .map((it: any) => {
          const t = it?.track || it;
          return mk(t?.trackName ?? t?.title ?? t?.name, t?.artistName ?? t?.artist, t?.albumName ?? t?.album);
        })
        .filter(Boolean) as ImportedTrack[];
      if (tracks.length) {
        out.push({
          id: `file:playlist:${idx}`,
          service: "file",
          kind: "playlist",
          name: String(pl?.name || `${baseName} ${idx + 1}`),
          tracks: dedupe(tracks),
        });
      }
    });
  }

  if (out.length) return out;

  // Generic: array of track-like objects, or { tracks|items|songs: [...] }
  const arr = Array.isArray(data)
    ? data
    : Array.isArray(data?.tracks)
      ? data.tracks
      : Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.songs)
          ? data.songs
          : null;
  if (!arr) return null;
  const tracks = arr
    .map((raw: any) => {
      const t = raw?.track && typeof raw.track === "object" ? raw.track : raw;
      if (typeof t === "string") return parseLine(t);
      const artists = Array.isArray(t?.artists)
        ? t.artists.map((a: any) => (typeof a === "string" ? a : a?.name)).filter(Boolean).join(", ")
        : t?.artist ?? t?.artistName ?? t?.author ?? t?.user?.username;
      const durMs = Number(t?.duration_ms ?? t?.durationMs ?? 0);
      const dur = durMs > 1000 ? durMs / 1000 : Number(t?.durationSec ?? t?.duration ?? 0) || null;
      return mk(t?.title ?? t?.name ?? t?.trackName ?? t?.track, artists, t?.album?.name ?? t?.album ?? t?.albumName, dur);
    })
    .filter(Boolean) as ImportedTrack[];
  return single(baseName, tracks);
}

// ───────────────────────── CSV ─────────────────────────

function looksLikeCsv(text: string): boolean {
  const first = text.split(/\r?\n/, 1)[0] || "";
  return /(track|title|song|name|название|трек)/i.test(first) && /(artist|исполнитель|артист)/i.test(first) && /[,;\t]/.test(first);
}

/** RFC 4180-ish CSV reader with quoted fields and auto-detected delimiter. */
export function parseCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  const counts = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length - 1] as const);
  const delim = counts.sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === delim) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

export function parseCsvTracks(text: string): ImportedTrack[] {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const find = (...patterns: RegExp[]) => header.findIndex((h) => patterns.some((p) => p.test(h)));
  const titleIdx = find(/^track name$/, /^(track|song)?\s*title$/, /^title$/, /^name$/, /^track$/, /^song$/, /название|трек/);
  const artistIdx = find(/^artist name\(s\)$/, /^artists?( name)?$/, /исполнител|артист/);
  const albumIdx = find(/^album name$/, /^album$/, /альбом/);
  const durIdx = find(/duration \(ms\)/, /^duration$/, /^length$/, /длительн/);
  if (titleIdx < 0 || artistIdx < 0) return [];
  const msColumn = durIdx >= 0 && /ms/.test(header[durIdx]);

  return rows
    .slice(1)
    .map((r) => {
      const rawDur = durIdx >= 0 ? (r[durIdx] || "").trim() : "";
      let dur: number | null = null;
      if (rawDur) {
        dur = rawDur.includes(":") ? parseClock(rawDur) : Number(rawDur) || null;
        if (dur && msColumn) dur = dur / 1000;
      }
      // Exportify joins multiple artists with ","; keep them, the matcher handles lists
      return mk(r[titleIdx], r[artistIdx], albumIdx >= 0 ? r[albumIdx] : null, dur);
    })
    .filter(Boolean) as ImportedTrack[];
}

// ───────────────────────── M3U ─────────────────────────

export function parseM3u(text: string): ImportedTrack[] {
  const out: ImportedTrack[] = [];
  let pending: { dur: number | null; label: string } | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const info = line.match(/^#EXTINF:\s*(-?\d+)[^,]*,(.*)$/i);
    if (info) {
      const d = Number(info[1]);
      pending = { dur: d > 0 ? d : null, label: info[2].trim() };
      continue;
    }
    if (line.startsWith("#")) continue;
    // Path or URL line: prefer #EXTINF label, else the file name
    const label = pending?.label || decodeURIComponentSafe(line.split(/[\\/]/).pop() || "").replace(/\.[a-z0-9]{2,4}$/i, "");
    const parsed = parseLine(label);
    if (parsed) out.push({ ...parsed, durationSec: pending?.dur ?? parsed.durationSec ?? null });
    pending = null;
  }
  return out;
}

// ───────────────────────── Plain text ─────────────────────────

export function parseTextList(text: string): ImportedTrack[] {
  return text
    .split(/\r?\n/)
    .map((l) => parseLine(l))
    .filter(Boolean) as ImportedTrack[];
}

/** Parse one human-written line into artist/title. Returns null for blank/comment lines. */
export function parseLine(raw: string): ImportedTrack | null {
  let line = raw.trim();
  if (!line || line.startsWith("#") || line.startsWith("//")) return null;
  line = line.replace(/^\s*\d{1,4}[.)]\s+/, ""); // "12. " / "3) " numbering
  line = line.replace(/^[-*•]\s+/, ""); // bullets

  let dur: number | null = null;
  const durMatch = line.match(/[\s([]((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?\s*$/);
  if (durMatch) {
    dur = parseClock(durMatch[1]);
    line = line.slice(0, durMatch.index).trim();
  }

  if (line.includes("\t")) {
    const [a, b] = line.split("\t");
    return mk(b, a, null, dur);
  }
  // "Artist - Title" with any dash surrounded by spaces (first separator wins)
  const dash = line.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dash) return mk(dash[2], dash[1], null, dur);
  // (No "Title by Artist" rule: it would split titles like "Stand by Me".)
  // "Artist: Title" (but not times)
  const colon = line.match(/^([^:]{2,}):\s+(.+)$/);
  if (colon) return mk(colon[2], colon[1], null, dur);
  // Title only — still searchable
  return mk(line, "", null, dur);
}

// ───────────────────────── helpers ─────────────────────────

export function parseClock(value: string): number | null {
  const parts = value.trim().split(":").map((p) => Number(p));
  if (!parts.length || parts.some((p) => !Number.isFinite(p))) return null;
  return parts.reduce((acc, p) => acc * 60 + p, 0) || null;
}

/** ISO-8601 duration "PT00H02M22S" -> 142 */
export function parseIsoDuration(value: string): number | null {
  const m = value.match(/^P(?:T)?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (!m) return null;
  const secs = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  return secs || null;
}

function mk(
  title: unknown,
  artist: unknown,
  album?: unknown,
  durationSec?: number | null
): ImportedTrack | null {
  const t = typeof title === "string" ? title.trim() : "";
  if (!t) return null;
  const a = typeof artist === "string" ? artist.trim() : "";
  const al = typeof album === "string" && album.trim() ? album.trim() : null;
  const d = durationSec && Number.isFinite(durationSec) && durationSec > 0 ? Math.round(durationSec) : null;
  return { title: t, artist: a, album: al, durationSec: d };
}

function dedupe(tracks: ImportedTrack[]): ImportedTrack[] {
  const seen = new Set<string>();
  return tracks.filter((t) => {
    const key = `${t.artist.toLowerCase()}\u0000${t.title.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
