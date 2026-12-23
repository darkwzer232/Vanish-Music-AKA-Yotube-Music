import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProgressStore } from "../src/store/useProgressStore";

/** A player like the real one: silent for `delay` ms after a load or seek, reports twice a second. */
const player = {
  id: "", pos: 0, playing: false, readyAt: 0, last: 0, delay: 1200, toggles: 0,
  tick() {
    const now = Date.now();
    if (player.playing && now > player.readyAt) player.pos += (now - Math.max(player.last, player.readyAt)) / 1000;
    player.last = now;
  },
  move(pos: number) {
    player.tick();
    player.pos = pos;
    player.readyAt = Date.now() + player.delay;
    useProgressStore.getState().setTick({ currentTime: pos });
  },
};
const app = {
  playback: { track: null as { id: string } | null, playbackRate: 1 },
  playTrack: async (t: { id: string }, _q: unknown, at: number, options?: { paused?: boolean }) => {
    app.playback.track = t;
    player.playing = !options?.paused;
    player.move(at);
    useProgressStore.getState().setTick({ isPlaying: player.playing, duration: 300 });
  },
  seekTo: async (at: number) => player.move(at),
  togglePlay: async () => {
    player.tick();
    player.toggles += 1;
    player.playing = !player.playing;
    useProgressStore.getState().setTick({ isPlaying: player.playing });
  },
  setPlaybackRate: async () => {},
};
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../src/lib/tauriVanish", () => ({ isTauri: () => false }));
vi.mock("../src/store/useAppStore", () => ({
  setTrackEndGuard: () => {},
  useAppStore: { getState: () => app, subscribe: () => () => {} },
}));
const { guestSync, useSocial } = await import("../src/social/social");

const SKEW = 7000; // the host's clock is 7 s ahead
const track = { id: "dQw4w9WgXcQ", title: "T", artist: "A", durationSec: 300, thumbnail: "" };
let start = 0;
const hostPos = () => (Date.now() - start) / 1000;
let guest: ReturnType<typeof guestSync>;
let stop = () => {};

async function run(ms: number) {
  for (let t = 0; t < ms; t += 50) {
    await vi.advanceTimersByTimeAsync(50);
    player.tick();
    if (t % 450 === 0) useProgressStore.getState().setTick({ currentTime: player.pos });
    if (t % 5000 === 0) guest.state({ track, positionSec: hostPos(), playing: true, sentAt: Date.now() + SKEW, name: "Лиза" });
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  Object.assign(player, { id: "", pos: 0, playing: false, readyAt: 0, last: Date.now(), toggles: 0 });
  app.playback.track = null;
  start = Date.now() - 40_000;
  useSocial.setState({ room: { code: "7K2M9QXA4B", host: false, members: [], hostName: "", hostOnline: true, held: false } });
  const send = async (m: { event: string; payload: { at: number } }) => {
    if (m.event === "ping") setTimeout(() => guest.pong({ to: "me", at: m.payload.at, hostAt: Date.now() + SKEW }), 60);
    return "ok";
  };
  guest = guestSync({ send } as unknown as Parameters<typeof guestSync>[0], "me");
  stop = guest.start();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe("a guest in a room", () => {
  it("lands within half a second of the host, across different clocks and a slow player", async () => {
    await run(20_000);
    expect(Math.abs(player.pos - hostPos())).toBeLessThan(0.6);
    expect(useSocial.getState().room?.hostName).toBe("Лиза");
  });

  it("does not start the music when the host is paused", async () => {
    guest.state({ track, positionSec: 40, playing: false, sentAt: Date.now() + SKEW, name: "Лиза" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(app.playback.track?.id).toBe(track.id);
    expect(player.playing).toBe(false);
    expect(player.toggles).toBe(0);
  });

  it("stays paused after a pause of its own, then catches up", async () => {
    await run(10_000);
    await app.togglePlay();
    await run(15_000);
    expect(player.playing).toBe(false);
    expect(useSocial.getState().room?.held).toBe(true);
    await app.togglePlay();
    await run(12_000);
    expect(Math.abs(player.pos - hostPos())).toBeLessThan(0.6);
  });
});
