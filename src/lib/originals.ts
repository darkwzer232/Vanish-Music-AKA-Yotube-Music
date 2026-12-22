import type { Track } from "../types/music";

/**
 * Which video plays for a song instead of its own: the uncensored version. The song in the
 * library, queue and history stays the same one. Kept on this device.
 */
interface Entry {
  /** "" = play the song's own video. */
  video: string;
  /** Chosen by the user in the track menu: never looked up again, and works with the setting off. */
  user?: true;
  at: number;
}

const KEY = "vanish.originals";
const MAX = 2000;
/** A song without an explicit version is looked up again after this long. */
const RETRY_MS = 30 * 24 * 3600_000;
/** Playback waits this long for a first lookup; a later one is used the next time. */
const WAIT_MS = 1500;

let entries: Record<string, Entry> | null = null;
const running = new Map<string, Promise<string>>();

function all(): Record<string, Entry> {
  if (entries) return entries;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    entries = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    entries = {};
  }
  return entries!;
}

function put(id: string, entry: Entry) {
  const map = all();
  map[id] = entry;
  const ids = Object.keys(map);
  if (ids.length > MAX) {
    // Lookups can be repeated, the user's choices cannot.
    const old = ids.filter((i) => !map[i].user).sort((a, b) => map[a].at - map[b].at);
    old.slice(0, ids.length - MAX + 100).forEach((i) => delete map[i]);
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    // Full or blocked storage: works until the app closes.
  }
}

/** The replacement that is already known, without looking anything up. */
export function knownOriginal(id: string, auto: boolean): string | null {
  const e = all()[id];
  return e && typeof e.video === "string" && e.video && (e.user || auto) ? e.video : null;
}

export function chooseOriginal(id: string, video: string | null) {
  put(id, { video: video ?? "", user: true, at: Date.now() });
}

/** Looks the song up once; the answer is kept. */
export function lookUp(track: Track, find: (t: Track) => Promise<Track | null>): Promise<string> {
  const e = all()[track.id];
  if (e && (e.user || e.video || Date.now() - e.at < RETRY_MS)) return Promise.resolve(e.video);
  // Marked explicit, or no length to compare: nothing to look for.
  if (track.explicit || !track.durationSec) return Promise.resolve("");
  let job = running.get(track.id);
  if (!job) {
    job = find(track)
      .then((found) => {
        // The user may have chosen in the meantime.
        if (!all()[track.id]?.user) put(track.id, { video: found?.id ?? "", at: Date.now() });
        return all()[track.id].video;
      })
      .catch(() => "") // offline: ask again next time
      .finally(() => running.delete(track.id));
    running.set(track.id, job);
  }
  return job;
}

/** The video to play for a song, or null for its own. */
export async function videoFor(track: Track, auto: boolean, find: (t: Track) => Promise<Track | null>): Promise<string | null> {
  if (!auto) return knownOriginal(track.id, false);
  const late = new Promise<string>((done) => setTimeout(() => done(""), WAIT_MS));
  return (await Promise.race([lookUp(track, find), late])) || null;
}
