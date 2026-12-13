import type { Track } from "./music";

/** Where an imported list came from. */
export type ImportService = "spotify" | "yandex" | "soundcloud" | "file";

/** A song as described by another service, before it is found on YouTube Music. */
export interface ImportedTrack {
  title: string;
  artist: string;
  album?: string | null;
  durationSec?: number | null;
}

/** One list that can be imported: liked songs or a playlist/album. */
export interface ImportedCollection {
  id: string;
  service: ImportService;
  kind: "likes" | "playlist";
  name: string;
  tracks: ImportedTrack[];
  /** Set when the source could only return part of the list (e.g. public Spotify page = first 100). */
  truncatedNote?: string | null;
}

export type MatchStatus = "matched" | "weak" | "missing";

export interface MatchedTrack {
  source: ImportedTrack;
  status: MatchStatus;
  /** 0..1 confidence of the chosen YouTube Music track */
  score: number;
  match: Track | null;
}

export interface ImportJobProgress {
  jobId: string;
  state: "matching" | "done" | "cancelled" | "error";
  collectionName: string;
  done: number;
  total: number;
  matched: number;
  weak: number;
  missing: number;
  error?: string | null;
}

export interface ImportJobResult {
  jobId: string;
  collections: Array<{
    collection: Omit<ImportedCollection, "tracks">;
    results: MatchedTrack[];
  }>;
}

export interface ImportSaveRequest {
  /** Collection name -> YouTube Music tracks to save, in source order */
  items: Array<{ name: string; kind: "likes" | "playlist"; tracks: Track[] }>;
  /** Liked lists go to Favorites (true) or become a playlist named after them (false) */
  likesToFavorites: boolean;
}

export interface ImportAccountStatus {
  spotify: boolean;
  yandex: boolean;
  soundcloud: boolean;
}

export type ImportResult<T> = { ok: true; data: T } | { ok: false; error: string };
