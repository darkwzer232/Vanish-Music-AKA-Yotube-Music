import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

import { cleanNowPlaying } from "../src/social/social";

describe("what a friend plays", () => {
  it("drops what would break the page", () => {
    const np = cleanNowPlaying({ id: "dQw4w9WgXcQ", title: {}, artist: ["x"], thumbnail: "https://evil.example/a.png", playing: "yes", room: "../x" });
    expect(np).toEqual({ id: "dQw4w9WgXcQ", title: "", artist: "", thumbnail: "", playing: false, room: null });
    expect(cleanNowPlaying({ title: "no id" })).toBeNull();
    expect(cleanNowPlaying(null)).toBeNull();
  });
  it("keeps a normal track and room", () => {
    expect(cleanNowPlaying({ id: "dQw4w9WgXcQ", title: "a", artist: "b", thumbnail: "", playing: true, room: "ABCDE12345" }))
      .toMatchObject({ title: "a", artist: "b", playing: true, room: "ABCDE12345" });
  });
});
