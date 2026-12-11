import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "./storage";
import type { LyricLine, LyricsResponse } from "./types";

interface LrcLibRecord {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  instrumental?: boolean;
}

const MEM_CACHE_LIMIT = 150;
const FETCH_TIMEOUT_MS = 8000;

export class LyricsService {
  // LRU (Map keeps insertion order). Was unbounded: grew for every track ever played in a session.
  private memCache = new Map<string, LyricsResponse>();
  // De-duplicate concurrent requests for the same track (track change + island + retry)
  private inFlight = new Map<string, Promise<LyricsResponse>>();

  private remember(trackId: string, res: LyricsResponse) {
    this.memCache.delete(trackId);
    this.memCache.set(trackId, res);
    if (this.memCache.size > MEM_CACHE_LIMIT) {
      const oldest = this.memCache.keys().next().value;
      if (oldest !== undefined) this.memCache.delete(oldest);
    }
  }

  async fetch(
    trackId: string,
    title: string,
    artist: string,
    album?: string | null,
    durationSec = 0
  ): Promise<LyricsResponse> {
    const mem = this.memCache.get(trackId);
    if (mem) {
      this.remember(trackId, mem); // bump recency
      return mem;
    }
    const pending = this.inFlight.get(trackId);
    if (pending) return pending;
    const job = this.fetchUncached(trackId, title, artist, album, durationSec).finally(() => {
      this.inFlight.delete(trackId);
    });
    this.inFlight.set(trackId, job);
    return job;
  }

  private cacheFile(trackId: string): string {
    const dir = path.join(getDataDir(), "lyrics-cache");
    fs.mkdirSync(dir, { recursive: true });
    const safe = trackId.replace(/[^a-zA-Z0-9_-]/g, "");
    return path.join(dir, `${safe}.json`);
  }

  private async fetchUncached(
    trackId: string,
    title: string,
    artist: string,
    album?: string | null,
    durationSec = 0
  ): Promise<LyricsResponse> {
    const disk = this.cacheFile(trackId);
    try {
      if (fs.existsSync(disk)) {
        const parsed = JSON.parse(fs.readFileSync(disk, "utf8")) as LyricsResponse;
        this.remember(trackId, parsed);
        return parsed;
      }
    } catch {
      // ignore corrupted cache
    }

    const cleanTitle = cleanTrackTitle(title);
    const cleanArtist = artist.split(/[,&•·]/)[0]?.trim() || artist;

    let record = await this.queryGet(cleanTitle, cleanArtist, album, durationSec);
    if (!record) {
      record = await this.querySearch(cleanTitle, cleanArtist);
    }

    const response: LyricsResponse = record
      ? {
          trackId,
          synced: record.syncedLyrics ? parseLrc(record.syncedLyrics) : [],
          plain: record.plainLyrics || null,
          source: "LRCLIB",
          instrumental: Boolean(record.instrumental),
        }
      : {
          trackId,
          synced: [],
          plain: null,
          source: "LRCLIB",
          instrumental: false,
        };

    if (response.synced.length > 0 || response.plain || response.instrumental) {
      this.remember(trackId, response);
      try {
        fs.writeFileSync(disk, JSON.stringify(response), "utf8");
      } catch {
        // ignore disk cache error
      }
    }

    return response;
  }

  private async queryGet(
    title: string,
    artist: string,
    album?: string | null,
    durationSec = 0
  ): Promise<LrcLibRecord | null> {
    const params = new URLSearchParams({
      track_name: title,
      artist_name: artist,
    });
    if (album && album.trim()) params.set("album_name", album.trim());
    if (durationSec > 5) params.set("duration", String(Math.round(durationSec)));

    try {
      const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
        headers: { "User-Agent": "VanishSound/1.1.0 (https://github.com/vanish-sound)" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      return (await res.json()) as LrcLibRecord;
    } catch {
      return null;
    }
  }

  private async querySearch(title: string, artist: string): Promise<LrcLibRecord | null> {
    const q = `${artist} ${title}`.trim();
    try {
      const res = await fetch(
        `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`,
        {
          headers: { "User-Agent": "VanishSound/1.1.0 (https://github.com/vanish-sound)" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        }
      );
      if (!res.ok) return null;
      const list = (await res.json()) as LrcLibRecord[];
      if (!Array.isArray(list) || list.length === 0) return null;
      return list.find((r) => Boolean(r.syncedLyrics)) || list[0];
    } catch {
      return null;
    }
  }
}

function cleanTrackTitle(raw: string): string {
  return raw
    .replace(/\s*[\(\[]\s*(official|lyric|audio|video|hd|4k|feat\.|ft\.)[^\)\]]*[\)\]]/gi, "")
    .trim();
}

export function parseLrc(raw: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const tagRegex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const row of raw.split(/\r?\n/)) {
    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    tagRegex.lastIndex = 0;
    while ((match = tagRegex.exec(row)) !== null) {
      const min = Number(match[1]);
      const sec = Number(match[2]);
      const frac = match[3] || "0";
      const ms =
        frac.length === 1
          ? Number(frac) * 100
          : frac.length === 2
            ? Number(frac) * 10
            : Number(frac.slice(0, 3));
      timestamps.push(min * 60_000 + sec * 1000 + ms);
    }
    const text = row.replace(tagRegex, "").trim();
    for (const timeMs of timestamps) {
      lines.push({ timeMs, text });
    }
  }

  return lines.sort((a, b) => a.timeMs - b.timeMs);
}
