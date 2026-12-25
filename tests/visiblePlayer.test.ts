import { describe, expect, it } from "vitest";
import { applyView, asStatus, embedUrl, measure, playerMessage, YOUTUBE, type View } from "../src/lib/visiblePlayer";

const view: View = {
  session: 8, revision: 1, seekId: 0, videoId: "a1b2c3d4e5F", active: true,
  play: true, position: 15.7, volume: 0, muted: true, rate: 1,
};
describe("visible player boundary", () => {
  it("only accepts messages from this exact YouTube frame", () => {
    const frame = {} as Window;
    const event = { origin: YOUTUBE, source: frame, data: '{"event":"onReady"}' };
    expect(playerMessage(event, frame)?.event).toBe("onReady");
    expect(playerMessage(event, {} as Window)).toBeNull();
    expect(playerMessage({ ...event, origin: YOUTUBE + ".invalid" }, frame)).toBeNull();
    expect(playerMessage({ ...event, data: "bad" }, frame)).toBeNull();
    expect(playerMessage({ ...event, source: null }, null)).toBeNull();
  });
  it("uses the host origin, keeps controls and waits for visible playback", () => {
    const origin = "https://tauri.localhost";
    const url = new URL(embedUrl(view, origin));
    expect(url.origin).toBe(YOUTUBE);
    expect(url.searchParams.get("origin")).toBe(origin);
    expect(url.searchParams.get("start")).toBe("15");
    expect(url.searchParams.get("autoplay")).toBe("0");
    expect(url.searchParams.get("controls")).toBe("1");
    expect(() => embedUrl({ ...view, videoId: "../other" }, origin)).toThrow();
  });
  it("does not mistake unstarted, cued or malformed data for a track end", () => {
    expect(asStatus(0)).toBe("ended");
    for (const value of [-1, 5, "0", null]) expect(asStatus(value)).toBeNull();
    expect(measure(-1)).toBeNull();
    expect(measure(Infinity)).toBeNull();
    expect(measure(0)).toBe(0);
  });
  it("mutes before playing and does not issue play during a volume change", () => {
    const calls: string[] = [];
    const send = (method: string) => calls.push(method);
    applyView(view, null, send);
    expect(calls[0]).toBe("mute");
    expect(calls.at(-1)).toBe("playVideo");
    calls.length = 0;
    applyView({ ...view, muted: false, volume: 50 }, view, send);
    expect(calls).toEqual(["setVolume", "unMute"]);
    calls.length = 0;
    applyView({ ...view, play: false, seekId: 1 }, view, send);
    expect(calls).toEqual(["seekTo", "pauseVideo"]);
  });
});
