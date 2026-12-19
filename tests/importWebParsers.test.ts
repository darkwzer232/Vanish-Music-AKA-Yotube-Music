import { describe, expect, it } from "vitest";
import {
  parsePathfinderBody,
  pathfinderLikedCount,
  pathfinderPlaylists,
  pathfinderTotal,
  pathfinderTracks,
  soundcloudClientId,
  soundcloudTrack,
} from "../electron/importWebParsers";

// Shape taken from a real fetchPlaylist answer of the Spotify web player (trimmed)
const playlistPage = {
  data: {
    playlistV2: {
      __typename: "Playlist",
      content: {
        __typename: "PlaylistItemsPage",
        totalCount: 50,
        pagingInfo: { limit: 25, offset: 0 },
        items: [
          {
            itemV2: {
              __typename: "TrackResponseWrapper",
              data: {
                __typename: "Track",
                albumOfTrack: { name: "NITROUS", artists: { items: [{ profile: { name: "Don Toliver" } }] } },
                artists: { items: [{ profile: { name: "Don Toliver" } }, { profile: { name: "Tame Impala" } }] },
                trackDuration: { totalMilliseconds: 187906 },
                name: "VOGUE (feat. Tame Impala & FKA Twigs)",
              },
            },
          },
          { itemV2: { __typename: "EpisodeResponseWrapper", data: { __typename: "Episode", name: "Podcast" } } },
        ],
      },
    },
  },
};

describe("Spotify pathfinder readers", () => {
  it("reads tracks with artists, album and duration, skipping episodes", () => {
    expect(pathfinderTracks(playlistPage)).toEqual([
      { title: "VOGUE (feat. Tame Impala & FKA Twigs)", artist: "Don Toliver, Tame Impala", album: "NITROUS", durationSec: 188 },
    ]);
  });

  it("finds tracks under a differently named wrapper (liked songs)", () => {
    const liked = {
      data: {
        me: {
          library: {
            tracks: {
              totalCount: 1,
              items: [{ track: { data: { __typename: "Track", name: "Song", artists: { items: [{ profile: { name: "A" } }] } } } }],
            },
          },
        },
      },
    };
    expect(pathfinderTracks(liked)).toEqual([{ title: "Song", artist: "A", album: null, durationSec: null }]);
    expect(pathfinderTotal(liked)).toBe(1);
  });

  it("reads the total count of the list", () => {
    expect(pathfinderTotal(playlistPage)).toBe(50);
    expect(pathfinderTotal({ data: {} })).toBeNull();
  });

  it("lists playlists once, ignoring folders and liked-songs entries", () => {
    const lib = {
      data: {
        me: {
          libraryV3: {
            totalCount: 3,
            items: [
              { item: { data: { __typename: "Playlist", uri: "spotify:playlist:a", name: "Mix" } } },
              { item: { data: { __typename: "Folder", uri: "spotify:user:x:folder:1", name: "Folder" } } },
              { item: { data: { __typename: "Playlist", uri: "spotify:playlist:a", name: "Mix" } } },
              { item: { data: { __typename: "PseudoPlaylist", uri: "spotify:collection:tracks", name: "Liked" } } },
            ],
          },
        },
      },
    };
    expect(pathfinderPlaylists(lib)).toEqual([{ uri: "spotify:playlist:a", name: "Mix" }]);
  });

  it("reads the liked-songs count from the library listing", () => {
    const lib = (count: unknown) => ({
      data: { me: { libraryV3: { items: [{ item: { data: { __typename: "PseudoPlaylist", uri: "spotify:collection:tracks", name: "Liked Songs", count } } }] } } },
    });
    expect(pathfinderLikedCount(lib(0))).toBe(0);
    expect(pathfinderLikedCount(lib(42))).toBe(42);
    expect(pathfinderLikedCount(lib("x"))).toBeNull();
    expect(pathfinderLikedCount({ data: {} })).toBeNull();
  });

  it("parses request bodies and rejects other JSON", () => {
    const body = parsePathfinderBody('{"operationName":"fetchPlaylist","variables":{"uri":"spotify:playlist:a","offset":0}}');
    expect(body?.operationName).toBe("fetchPlaylist");
    expect(parsePathfinderBody('{"events":[]}')).toBeNull();
    expect(parsePathfinderBody("not json")).toBeNull();
    expect(parsePathfinderBody(null)).toBeNull();
  });
});

describe("SoundCloud readers", () => {
  it("prefers publisher metadata", () => {
    expect(
      soundcloudTrack({
        title: "Turn Off The Lights",
        duration: 30000,
        full_duration: 215000,
        user: { username: "dogblood" },
        publisher_metadata: { artist: "Dog Blood", album_title: "Turn Off The Lights EP" },
      })
    ).toEqual({ title: "Turn Off The Lights", artist: "Dog Blood", album: "Turn Off The Lights EP", durationSec: 215 });
  });

  it("splits uploader titles of the form 'Artist - Song'", () => {
    expect(soundcloudTrack({ title: "Skrillex - Rumble", duration: 200000, user: { username: "someone" } })).toEqual({
      title: "Rumble",
      artist: "Skrillex",
      album: null,
      durationSec: 200,
    });
  });

  it("moves artists out of the title when it repeats them", () => {
    expect(
      soundcloudTrack({ title: "Skrillex & Nai Barghouti - Xena", duration: 252000, publisher_metadata: { artist: "Skrillex" } })
    ).toEqual({ title: "Xena", artist: "Skrillex & Nai Barghouti", album: null, durationSec: 252 });
    expect(soundcloudTrack({ title: "Intro - Live", publisher_metadata: { artist: "Band" } })).toMatchObject({
      title: "Intro - Live",
      artist: "Band",
    });
  });

  it("falls back to the uploader name", () => {
    expect(soundcloudTrack({ title: "Untitled jam", user: { username: "bob" } })?.artist).toBe("bob");
    expect(soundcloudTrack({ id: 5 })).toBeNull();
  });

  it("takes client_id from a request URL", () => {
    expect(soundcloudClientId("https://api-v2.soundcloud.com/users/1/likes?client_id=abc&limit=24")).toBe("abc");
    expect(soundcloudClientId("https://api-v2.soundcloud.com/announcements")).toBeNull();
    expect(soundcloudClientId("::")).toBeNull();
  });
});
