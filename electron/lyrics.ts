import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "./storage";
import type { LyricLine, LyricsResponse } from "./types";

interface LrcLibRecord {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  instrumental?: boolean;
}

export class LyricsService {
  private memCache = new Map<string, LyricsResponse>();

  private cacheFile(trackId: string): string {
    const dir = path.join(getDataDir(), "lyrics-cache");
    fs.mkdirSync(dir, { recursive: true });
    const safe = trackId.replace(/[^a-zA-Z0-9_-]/g, "");
    return path.join(dir, `${safe}.json`);
  }

  async fetch(
    trackId: string,
    title: string,
    artist: string,
    album?: string | null,
    durationSec = 0
  ): Promise<LyricsResponse> {
    const mem = this.memCache.get(trackId);
    if (mem) return mem;

    const disk = this.cacheFile(trackId);
    try {
      if (fs.existsSync(disk)) {
        const parsed = JSON.parse(fs.readFileSync(disk, "utf8")) as LyricsResponse;
        this.memCache.set(trackId, parsed);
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
      this.memCache.set(trackId, response);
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
