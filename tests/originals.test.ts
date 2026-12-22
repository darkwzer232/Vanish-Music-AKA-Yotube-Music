import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "../src/types/music";

const track = (id: string, extra: Partial<Track> = {}): Track => ({ id, title: "t", artist: "a", durationSec: 180, thumbnail: "", ...extra });

describe("uncensored versions", () => {
  let m: typeof import("../src/lib/originals");
  let saved: Record<string, string>;
  beforeEach(async () => {
    saved = {};
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => saved[k] ?? null,
      setItem: (k: string, v: string) => void (saved[k] = v),
    });
    vi.resetModules();
    m = await import("../src/lib/originals");
  });

  it("looks a song up once and keeps the answer", async () => {
    const find = vi.fn(async () => track("explicit"));
    expect(await m.videoFor(track("clean"), true, find)).toBe("explicit");
    expect(await m.videoFor(track("clean"), true, find)).toBe("explicit");
    expect(find).toHaveBeenCalledTimes(1);
    expect(await m.videoFor(track("clean"), false, find)).toBeNull();
  });

  it("does not look up songs already marked explicit", async () => {
    const find = vi.fn(async () => track("x"));
    expect(await m.videoFor(track("e", { explicit: true }), true, find)).toBeNull();
    expect(find).not.toHaveBeenCalled();
  });

  it("asks again after a failure", async () => {
    const find = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(track("explicit"));
    expect(await m.videoFor(track("c"), true, find)).toBeNull();
    expect(await m.videoFor(track("c"), true, find)).toBe("explicit");
  });

  it("the user's choice wins, also over a lookup in progress and with the setting off", async () => {
    let answer!: (t: Track) => void;
    const slow = m.videoFor(track("c"), true, () => new Promise((r) => (answer = r)));
    m.chooseOriginal("c", "old-upload");
    answer(track("explicit"));
    expect(await slow).toBe("old-upload");
    expect(m.knownOriginal("c", false)).toBe("old-upload");
    m.chooseOriginal("c", null);
    expect(m.knownOriginal("c", true)).toBeNull();
    expect(await m.videoFor(track("c"), true, async () => track("explicit"))).toBeNull();
  });

  it("survives broken storage", () => {
    saved["vanish.originals"] = "[oops";
    expect(m.knownOriginal("c", true)).toBeNull();
  });
});
