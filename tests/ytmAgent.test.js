import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const script = readFileSync(new URL("../src-tauri/src/ytm/agent.js", import.meta.url), "utf8");

// The real agent in an isolated page. Track the actual connections to the speaker,
// since a running video and a valid currentTime don't imply that it is audible.
function page() {
  const sources = new Map();
  const destination = {};
  const param = () => ({ setTargetAtTime() {} });
  function node() {
    return {
      outputs: new Set(),
      connect(to) { this.outputs.add(to); },
      disconnect() { this.outputs.clear(); },
      gain: param(), frequency: {}, Q: {}, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {},
      frequencyBinCount: 512,
      getByteFrequencyData(bytes) { bytes.fill(100); },
    };
  }
  class AudioContext {
    state = "running";
    currentTime = 0;
    sampleRate = 48000;
    destination = destination;
    createMediaElementSource(el) {
      if (sources.has(el)) throw new Error("A second source for the same video");
      const source = node();
      sources.set(el, source);
      return source;
    }
    createGain = node;
    createBiquadFilter = node;
    createDynamicsCompressor = node;
    createAnalyser = node;
  }
  class Media extends EventTarget {
    paused = false;
    ended = false;
    readyState = 4;
    duration = 180;
    currentTime = 42;
    isConnected = true;
    pause() { this.paused = true; }
  }
  const a = new Media();
  const b = new Media();
  let active = a;
  const player = { classList: { contains: () => false }, pauseVideo: vi.fn(), getVideoData: () => ({ video_id: "current" }) };
  const documentEvents = {};
  const document = {
    cookie: "SOCS=set",
    addEventListener(type, cb) { documentEvents[type] = cb; },
    querySelector: (q) => q === "#movie_player" ? player : q.startsWith("video") ? active : null,
  };
  const window = { AudioContext };
  window.top = window;
  runInNewContext(script, {
    window, document, navigator: {}, HTMLMediaElement: Media, location: { hostname: "music.youtube.com" },
  });
  const api = window.__vanish;
  const reachesOutput = (n) => n === destination || [...n.outputs].some(reachesOutput);
  return {
    api, a, b, player,
    fire: (type, target) => documentEvents[type]({ target }),
    audible: (el) => sources.has(el) && reachesOutput(sources.get(el)),
    poll: (el) => {
      active = el;
      const snap = api.poll(true, false, 75, false);
      if (snap.isPlaying && !snap.hasEq) api.eq({ enabled: true, limiter: true });
      return snap;
    },
  };
}

describe("player page switching media elements", () => {
  it("reconnects a reused video and leaves only the current one audible", () => {
    const { api, a, b, poll, audible } = page();
    for (const el of [a, b, a, b, a]) {
      poll(el);
      expect(audible(el)).toBe(true);
      expect(audible(el === a ? b : a)).toBe(false);
      expect(api.levels()).toHaveLength(12);
    }
  });

  it("can reapply the equalizer to a previously disconnected video", () => {
    const { api, a, b, poll, audible } = page();
    poll(a);
    poll(b);
    a.paused = true;
    poll(a);
    api.eq({ enabled: false });
    expect(audible(a)).toBe(true);
    expect(audible(b)).toBe(false);
  });

  it("ignores an old video's end without losing the current video's end", () => {
    const { a, b, poll, player } = page();
    poll(a);
    poll(b);
    a.dispatchEvent(new Event("ended"));
    expect(player.pauseVideo).not.toHaveBeenCalled();
    expect(poll(b).ended).toBe(false);
    b.dispatchEvent(new Event("ended"));
    expect(poll(b).ended).toBe(true);
    expect(player.pauseVideo).toHaveBeenCalledTimes(1);
  });

  it("only lets the current video signal or clear a system interruption", () => {
    const { a, b, poll, fire } = page();
    poll(a);
    poll(b);
    a.paused = b.paused = true;
    fire("pause", a);
    expect(poll(b).systemPause).toBe(false);
    fire("pause", b);
    fire("play", a);
    expect(poll(b).systemPause).toBe(true);
    fire("play", b);
    expect(poll(b).systemPause).toBe(false);
  });
});
