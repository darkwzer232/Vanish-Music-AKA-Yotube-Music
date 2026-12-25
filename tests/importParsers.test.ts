import { describe, expect, it } from "vitest";
import {
  parseCsv,
  parseCsvTracks,
  parseImportFile,
  parseIsoDuration,
  parseLine,
  parseM3u,
} from "../electron/importParsers";

describe("parseLine", () => {
  it("splits 'Artist - Title' on any dash", () => {
    expect(parseLine("Кино — Группа крови")).toMatchObject({ artist: "Кино", title: "Группа крови" });
    expect(parseLine("Daft Punk - Get Lucky")).toMatchObject({ artist: "Daft Punk", title: "Get Lucky" });
    expect(parseLine("Radiohead – Creep")).toMatchObject({ artist: "Radiohead", title: "Creep" });
  });

  it("keeps hyphens inside names (only spaced dashes split)", () => {
    expect(parseLine("Jay-Z - 99 Problems")).toMatchObject({ artist: "Jay-Z", title: "99 Problems" });
  });

  it("strips numbering, bullets and a trailing duration", () => {
    expect(parseLine("12. Radiohead - Creep 3:56")).toEqual({
      artist: "Radiohead",
      title: "Creep",
      album: null,
      durationSec: 236,
    });
    expect(parseLine("• Muse - Uprising (5:03)")).toMatchObject({ title: "Uprising", durationSec: 303 });
  });

  it("does not split titles containing 'by'", () => {
    expect(parseLine("Ben E. King - Stand by Me")).toMatchObject({ artist: "Ben E. King", title: "Stand by Me" });
    expect(parseLine("Stand by Me")).toMatchObject({ artist: "", title: "Stand by Me" });
  });

  it("ignores blank lines and comments", () => {
    expect(parseLine("   ")).toBeNull();
    expect(parseLine("# my list")).toBeNull();
  });
});

describe("CSV", () => {
  it("handles quoted fields with commas and escaped quotes", () => {
    expect(parseCsv('a,b\n"x, y","say ""hi"""\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"'],
    ]);
  });

  it("reads Exportify exports (duration in ms, multiple artists)", () => {
    const csv = [
      "Track URI,Track Name,Artist Name(s),Album Name,Duration (ms),ISRC",
      'spotify:track:1,Get Lucky,"Daft Punk, Pharrell Williams",Random Access Memories,369626,USQX91300108',
    ].join("\r\n");
    expect(parseCsvTracks(csv)).toEqual([
      { title: "Get Lucky", artist: "Daft Punk, Pharrell Williams", album: "Random Access Memories", durationSec: 370 },
    ]);
  });

  it("detects semicolon delimiters and Russian headers", () => {
    const csv = "Исполнитель;Название;Альбом\nКино;Звезда по имени Солнце;Звезда по имени Солнце";
    expect(parseCsvTracks(csv)).toEqual([
      { title: "Звезда по имени Солнце", artist: "Кино", album: "Звезда по имени Солнце", durationSec: null },
    ]);
  });
});

describe("M3U", () => {
  it("uses #EXTINF labels and durations", () => {
    const m3u = "#EXTM3U\n#EXTINF:236,Radiohead - Creep\nC:\\Music\\creep.mp3\n#EXTINF:-1,Muse - Uprising\nhttp://x/stream";
    expect(parseM3u(m3u)).toEqual([
      { title: "Creep", artist: "Radiohead", album: null, durationSec: 236 },
      { title: "Uprising", artist: "Muse", album: null, durationSec: null },
    ]);
  });

  it("falls back to the file name", () => {
    expect(parseM3u("D:/music/Muse%20-%20Hysteria.flac")).toMatchObject([{ artist: "Muse", title: "Hysteria" }]);
  });
});

describe("parseImportFile", () => {
  it("reads Spotify YourLibrary.json as liked songs", () => {
    const json = JSON.stringify({
      tracks: [
        { artist: "Daft Punk", album: "Discovery", track: "One More Time", uri: "spotify:track:1" },
        { artist: "Daft Punk", album: "Discovery", track: "One More Time", uri: "spotify:track:1" },
      ],
      albums: [],
    });
    const cols = parseImportFile(json, "YourLibrary.json");
    expect(cols).toHaveLength(1);
    expect(cols[0]).toMatchObject({ kind: "likes", name: "Spotify — Liked Songs" });
    expect(cols[0].tracks).toHaveLength(1); // duplicates removed
  });

  it("reads every playlist from Spotify Playlist1.json", () => {
    const json = JSON.stringify({
      playlists: [
        { name: "Road", items: [{ track: { trackName: "Highway Star", artistName: "Deep Purple", albumName: "Machine Head" } }] },
        { name: "Empty", items: [] },
        { name: "Chill", items: [{ track: { trackName: "Teardrop", artistName: "Massive Attack" } }] },
      ],
    });
    const cols = parseImportFile(json, "Playlist1.json");
    expect(cols.map((c) => c.name)).toEqual(["Road", "Chill"]);
    expect(cols[0].tracks[0]).toEqual({ title: "Highway Star", artist: "Deep Purple", album: "Machine Head", durationSec: null });
  });

  it("reads generic JSON arrays with Spotify-API-shaped objects", () => {
    const json = JSON.stringify([{ name: "Creep", artists: [{ name: "Radiohead" }], duration_ms: 236000 }]);
    expect(parseImportFile(json, "export.json")[0].tracks).toEqual([
      { title: "Creep", artist: "Radiohead", album: null, durationSec: 236 },
    ]);
  });

  it("strips a BOM and falls back to plain text", () => {
    const cols = parseImportFile("\uFEFFКино — Кукушка\nRadiohead - Creep\n", "Любимое.txt");
    expect(cols[0].kind).toBe("playlist");
    expect(cols[0].name).toBe("Любимое");
    expect(cols[0].tracks.map((t) => t.artist)).toEqual(["Кино", "Radiohead"]);
  });

  it("marks liked-songs files by name", () => {
    expect(parseImportFile("A - B", "Liked Songs.txt")[0].kind).toBe("likes");
  });

  it("returns nothing for empty input", () => {
    expect(parseImportFile("  \n ", "x.txt")).toEqual([]);
  });
});

describe("parseIsoDuration", () => {
  it("parses SoundCloud schema.org durations", () => {
    expect(parseIsoDuration("PT00H02M22S")).toBe(142);
    expect(parseIsoDuration("PT1H0M5S")).toBe(3605);
    expect(parseIsoDuration("nope")).toBeNull();
  });
});
