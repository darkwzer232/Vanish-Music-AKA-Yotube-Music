import { describe, expect, it } from "vitest";
import { guestStep, HostClock, nextLead, PositionClock, type GuestView } from "../src/social/roomSync";

const view = (v: Partial<GuestView> = {}): GuestView => ({
  sameTrack: true, hostPlaying: true, want: 60, duration: 200, playing: true, buffering: false,
  position: 60, held: false, sinceMoveMs: 10_000, lead: 0.3, ...v,
});

describe("host clock", () => {
  it("finds a clock that is 7 s ahead, from the fastest reply", () => {
    const c = new HostClock();
    c.pong(1000, 8000 + 400, 1900); // slow and lopsided
    c.pong(2000, 9000 + 50, 2100);
    expect(c.offset).toBe(7000);
  });
  it("falls back to the fastest message for hosts that do not answer", () => {
    const c = new HostClock();
    c.message(8000, 1300);
    c.message(9000, 2080);
    expect(c.offset).toBe(6920);
  });
});

describe("position between reports", () => {
  it("moves on while playing, stands while paused, and stops when reports stop", () => {
    const p = new PositionClock();
    p.report(10, 1000);
    expect(p.now(1400, true)).toBeCloseTo(10.4);
    expect(p.now(1400, true, 2)).toBeCloseTo(10.8);
    expect(p.now(1400, false)).toBe(10);
    expect(p.now(60_000, true)).toBeCloseTo(11.5);
  });
});

describe("guest", () => {
  it("leaves a small difference alone and corrects a real one", () => {
    expect(guestStep(view({ position: 59.6 }))).toEqual({ do: "none" });
    expect(guestStep(view({ position: 58.5 }))).toEqual({ do: "seek", at: 60.3 });
    expect(guestStep(view({ position: 58.5, sinceMoveMs: 1000 }))).toEqual({ do: "none" });
    expect(guestStep(view({ position: 58.5, buffering: true }))).toEqual({ do: "none" });
  });
  it("follows the track, play and pause", () => {
    expect(guestStep(view({ sameTrack: false }))).toEqual({ do: "load", at: 60.3 });
    expect(guestStep(view({ playing: false }))).toEqual({ do: "play" });
    expect(guestStep(view({ hostPlaying: false }))).toEqual({ do: "pause" });
  });
  it("does not start the music for a guest who paused, nor restart an ended track", () => {
    expect(guestStep(view({ playing: false, held: true }))).toEqual({ do: "none" });
    expect(guestStep(view({ sameTrack: false, held: true }))).toEqual({ do: "none" });
    expect(guestStep(view({ playing: false, want: 199, position: 200 }))).toEqual({ do: "none" });
  });
  it("learns how much a seek loses", () => {
    expect(nextLead(0.3, 60, 60.8)).toBeCloseTo(1.1);
    expect(nextLead(0.3, 61, 60)).toBe(0);
    expect(nextLead(0.3, 50, 60)).toBe(0.3);
  });
});
