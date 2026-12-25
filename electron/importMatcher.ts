/**
 * Finds the YouTube Music equivalent of a song from another service.
 * Scoring is pure (unit-tested); network search is injected.
 */
import type { Track } from "./types";
import type { ImportedTrack, MatchedTrack } from "./importTypes";

export const MATCH_THRESHOLD = 0.72;
export const WEAK_THRESHOLD = 0.5;

// Version markers: a candidate carrying one the source doesn't have is probably the wrong recording
const VERSION_MARKERS = [
  "live",
  "remix",
  "cover",
  "karaoke",
  "instrumental",
  "acoustic",
  "sped up",
  "slowed",
  "nightcore",
  "8d",
  "reverb",
  "remake",
  "демо",
  "минус",
];

// Noise that differs between services for the same recording
const NOISE_PATTERNS = [
  /\((?:official|lyric|lyrics|audio|video|music video|visualizer|hd|hq|4k|explicit|clean)[^)]*\)/gi,
  /\[(?:official|lyric|lyrics|audio|video|music video|visualizer|hd|hq|4k|explicit|clean)[^\]]*\]/gi,
  /[([](?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+version)?[)\]]/gi,
  /\s-\s(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+version)?$/gi,
  /[([](?:feat|ft|featuring|при уч|при участии)\.?\s[^)\]]*[)\]]/gi,
  /\s(?:feat|ft|featuring)\.?\s.*$/gi,
];

export function normalize(text: string): string {
  let s = (text || "").toLowerCase();
  for (const p of NOISE_PATTERNS) s = s.replace(p, " ");
  s = s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // diacritics (é -> e); Cyrillic is untouched
    .replace(/ё/g, "е")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return s;
}

/** Sørensen–Dice over word tokens, with a bonus for exact normalized equality. */
export function titleSimilarity(a: string, b: string): number {
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = new Set(na.split(" "));
  const tb = new Set(nb.split(" "));
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  const dice = (2 * common) / (ta.size + tb.size);
  // "Song" vs "Song (Radio Edit)": one fully contains the other
  const contained = na.includes(nb) || nb.includes(na) ? 0.15 : 0;
  return Math.min(1, dice + contained);
}

export function splitArtists(artist: string): string[] {
  return (artist || "")
    .split(/\s*(?:,|&|\band\b|\bx\b|\bfeat\.?|\bft\.?|\bfeaturing\b|;|\/|\bи\b)\s*/i)
    .map((a) => normalize(a))
    .filter(Boolean);
}

/** 1 if any artist matches exactly, partial credit for shared words. */
export function artistSimilarity(source: string, candidate: string): number {
  const sa = splitArtists(source);
  const ca = splitArtists(candidate);
  if (!sa.length) return 0.5; // unknown artist: neutral
  if (!ca.length) return 0;
  if (sa.some((a) => ca.includes(a))) return 1;
  const sw = new Set(sa.flatMap((a) => a.split(" ")));
  const cw = ca.flatMap((a) => a.split(" "));
  const shared = cw.filter((w) => w.length > 1 && sw.has(w)).length;
  return shared ? Math.min(0.8, 0.4 + shared * 0.2) : 0;
}

export function durationScore(sourceSec: number | null | undefined, candidateSec: number): number {
  if (!sourceSec || !candidateSec) return 0.5;
  const diff = Math.abs(sourceSec - candidateSec);
  if (diff <= 3) return 1;
  if (diff <= 8) return 0.75;
  if (diff <= 20) return 0.35;
  return 0;
}

export function scoreCandidate(source: ImportedTrack, cand: Track): number {
  const title = titleSimilarity(source.title, cand.title);
  const artist = artistSimilarity(source.artist, cand.artist);
  const dur = durationScore(source.durationSec, cand.durationSec);
  let score = title * 0.55 + artist * 0.3 + dur * 0.15;

  const srcText = ` ${normalize(`${source.title} ${source.album || ""}`)} `;
  const candText = ` ${normalize(cand.title)} `;
  for (const marker of VERSION_MARKERS) {
    const m = ` ${marker} `;
    if (candText.includes(m) && !srcText.includes(m)) score -= 0.15;
  }
  // A title match with the wrong artist is usually a different song with the same name
  if (artist === 0 && source.artist) score = Math.min(score, 0.55);
  return Math.max(0, Math.min(1, score));
}

export function pickBest(source: ImportedTrack, candidates: Track[]): { match: Track | null; score: number } {
  let best: Track | null = null;
  let bestScore = 0;
  for (const c of candidates) {
    if (!c?.id) continue;
    const s = scoreCandidate(source, c);
    if (s > bestScore) {
      best = c;
      bestScore = s;
    }
  }
  return { match: best, score: bestScore };
}

export function classify(score: number): MatchedTrack["status"] {
  if (score >= MATCH_THRESHOLD) return "matched";
  if (score >= WEAK_THRESHOLD) return "weak";
  return "missing";
}

export function primaryArtist(artist: string): string {
  return (artist || "").split(/\s*(?:,|&|;|\bfeat\.?|\bft\.?)\s*/i)[0]?.trim() || "";
}

export function searchQueries(t: ImportedTrack): string[] {
  const title = t.title.replace(NOISE_PATTERNS[4], "").replace(NOISE_PATTERNS[5], "").trim() || t.title;
  const main = primaryArtist(t.artist);
  const qs = [main ? `${main} ${title}` : title];
  if (main) qs.push(title); // fallback when the artist is spelled differently (e.g. Cyrillic vs Latin)
  return qs;
}

export type SearchFn = (query: string) => Promise<Track[]>;

/** Search YouTube Music for one song, trying a broader query if the first one is weak. */
export async function matchOne(t: ImportedTrack, search: SearchFn): Promise<MatchedTrack> {
  let best: { match: Track | null; score: number } = { match: null, score: 0 };
  for (const q of searchQueries(t)) {
    let results: Track[] = [];
    try {
      results = await search(q);
    } catch {
      results = [];
    }
    const cand = pickBest(t, results.slice(0, 10));
    if (cand.score > best.score) best = cand;
    if (best.score >= MATCH_THRESHOLD) break;
  }
  const status = classify(best.score);
  return { source: t, status, score: Number(best.score.toFixed(3)), match: status === "missing" ? null : best.match };
}

/**
 * Match a list with limited parallelism (YouTube Music throttles bursts).
 * Results keep the source order. `shouldStop` lets the caller cancel between songs.
 */
export async function matchAll(
  list: ImportedTrack[],
  search: SearchFn,
  onEach: (done: number, result: MatchedTrack) => void,
  shouldStop: () => boolean = () => false,
  concurrency = 3
): Promise<MatchedTrack[]> {
  const out: MatchedTrack[] = new Array(list.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (!shouldStop()) {
      const i = next++;
      if (i >= list.length) return;
      out[i] = await matchOne(list[i], search);
      done++;
      onEach(done, out[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, list.length)) }, worker));
  return out.filter(Boolean);
}
