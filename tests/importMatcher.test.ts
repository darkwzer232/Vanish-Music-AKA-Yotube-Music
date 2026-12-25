import { describe, expect, it, vi } from "vitest";
import {
  artistSimilarity,
  classify,
  matchAll,
  matchOne,
  normalize,
  pickBest,
  scoreCandidate,
  searchQueries,
  titleSimilarity,
} from "../electron/importMatcher";
import type { Track } from "../electron/types";

const yt = (id: string, title: string, artist: string, durationSec: number): Track => ({
  id,
  title,
  artist,
  durationSec,
  thumbnail: "",
});

describe("normalize", () => {
  it("drops version noise, featured artists and accents, keeps Cyrillic", () => {
    expect(normalize("Get Lucky (feat. Pharrell Williams) [Official Video]")).toBe("get lucky");
    expect(normalize("Bohemian Rhapsody - Remastered 2011")).toBe("bohemian rhapsody");
    expect(normalize("Beyoncé")).toBe("beyonce");
    expect(normalize("Ёлка")).toBe("елка");
  });
});

describe("similarity", () => {
  it("treats equal titles as 1 and unrelated ones as low", () => {
    expect(titleSimilarity("Creep", "Creep (Remastered 2009)")).toBe(1);
    expect(titleSimilarity("Creep", "Karma Police")).toBeLessThan(0.2);
  });

  it("matches any artist in a list", () => {
    expect(artistSimilarity("Daft Punk, Pharrell Williams", "Pharrell Williams")).toBe(1);
    expect(artistSimilarity("Daft Punk", "Daft Punk & Julian Casablancas")).toBe(1);
    expect(artistSimilarity("Radiohead", "Coldplay")).toBe(0);
    expect(artistSimilarity("", "Anyone")).toBe(0.5);
  });
});

describe("scoreCandidate / pickBest", () => {
  const source = { title: "Creep", artist: "Radiohead", durationSec: 236 };

  it("prefers the original over live, cover and remix uploads", () => {
    const original = yt("a", "Creep", "Radiohead", 239);
    const live = yt("b", "Creep (Live)", "Radiohead", 260);
    const cover = yt("c", "Creep", "Postmodern Jukebox", 240);
    const best = pickBest(source, [live, cover, original]);
    expect(best.match?.id).toBe("a");
    expect(classify(best.score)).toBe("matched");
    expect(scoreCandidate(source, live)).toBeLessThan(scoreCandidate(source, original));
  });

  it("never fully trusts a same-title song by another artist", () => {
    expect(classify(scoreCandidate(source, yt("c", "Creep", "TLC", 269)))).not.toBe("matched");
  });

  it("allows a version marker the source asked for", () => {
    const s = { title: "Creep (Acoustic)", artist: "Radiohead", durationSec: null };
    expect(classify(scoreCandidate(s, yt("x", "Creep (Acoustic)", "Radiohead", 250)))).toBe("matched");
  });
});

describe("searchQueries", () => {
  it("searches by main artist + title, then title alone", () => {
    expect(searchQueries({ title: "Get Lucky (feat. Pharrell Williams)", artist: "Daft Punk, Pharrell Williams" })).toEqual([
      "Daft Punk Get Lucky",
      "Get Lucky",
    ]);
    expect(searchQueries({ title: "Unknown song", artist: "" })).toEqual(["Unknown song"]);
  });
});

describe("matchOne / matchAll", () => {
  it("falls back to a broader query when the first finds nothing good", async () => {
    const search = vi.fn(async (q: string) =>
      q === "Кино Кукушка" ? [] : [yt("k1", "Кукушка", "Кино", 400)]
    );
    const r = await matchOne({ title: "Кукушка", artist: "Кино", durationSec: 401 }, search);
    expect(search).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ status: "matched", match: { id: "k1" } });
  });

  it("reports missing songs without a match and survives search errors", async () => {
    const r = await matchOne({ title: "Nothing", artist: "Nobody" }, async () => {
      throw new Error("network");
    });
    expect(r).toMatchObject({ status: "missing", match: null, score: 0 });
  });

  it("keeps source order, limits parallelism and can be cancelled", async () => {
    let inFlight = 0;
    let peak = 0;
    const search = async (q: string) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      const title = q.replace(/^Artist /, "");
      return [yt(title, title, "Artist", 200)];
    };
    const list = Array.from({ length: 9 }, (_, i) => ({ title: `Song ${i}`, artist: "Artist", durationSec: 200 }));
    const progress: number[] = [];
    const out = await matchAll(list, search, (done) => progress.push(done));
    expect(out.map((r) => r.match?.id)).toEqual(list.map((t) => t.title));
    expect(peak).toBeLessThanOrEqual(3);
    expect(progress.at(-1)).toBe(9);

    let stop = false;
    const partial = await matchAll(list, search, (done) => {
      if (done >= 2) stop = true;
    }, () => stop);
    expect(partial.length).toBeLessThan(list.length);
  });
});
