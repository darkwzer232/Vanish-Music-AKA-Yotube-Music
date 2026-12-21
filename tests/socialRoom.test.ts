import { describe, expect, it, vi } from "vitest";

// The store module pulls in Tauri and the app store; only the pure helpers are tested here.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../src/lib/tauriVanish", () => ({ isTauri: () => false }));
vi.mock("../src/store/useAppStore", () => ({ useAppStore: { getState: () => ({ playback: {} }), subscribe: () => () => {} } }));

const { newRoomCode, normalizeRoomCode, targetPosition, ROOM_CODE } = await import("../src/social/social");

describe("listen-together rooms", () => {
  it("makes codes that pass the server's check", () => {
    for (let i = 0; i < 50; i++) expect(newRoomCode()).toMatch(ROOM_CODE);
  });

  it("reads codes typed by hand", () => {
    expect(normalizeRoomCode("abcd-efgh 12")).toBe("ABCDEFGH12");
    expect(normalizeRoomCode("O1IL234567")).toBe("0111234567");
    expect(normalizeRoomCode("short")).toBeNull();
  });

  it("moves a guest forward by the time the state was in flight, only while playing", () => {
    const sent = { track: null, positionSec: 30, playing: true, sentAt: 1_000 };
    expect(targetPosition(sent, 3_000)).toBe(32);
    expect(targetPosition({ ...sent, playing: false }, 3_000)).toBe(30);
    expect(targetPosition(sent, 500)).toBe(30);
  });
});
