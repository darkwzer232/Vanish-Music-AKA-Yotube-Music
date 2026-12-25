// Vanish player agent: injected into the hidden music.youtube.com window before the page's own
// scripts run (initialization script). Rust drives it with short calls such as
// `window.__vanish.play(75, false)` and reads `window.__vanish.poll(...)` every tick.
// Ported from electron/ytmEngine.ts. Keep the page-facing behaviour in step with it.
(() => {
  if (window.top !== window || window.__vanish) return;
  const host = location.hostname;

  // EU consent page: accept, then YouTube Music loads.
  if (host.startsWith("consent.")) {
    const accept = () => {
      const btn = document.querySelector(
        'form[action*="consent"] button[type="submit"], button[aria-label*="Accept"], button[aria-label*="Принять"], form button'
      );
      if (btn) btn.click();
    };
    document.addEventListener("DOMContentLoaded", () => setTimeout(accept, 300));
    return;
  }
  if (host !== "music.youtube.com") return;

  // Pre-seed the consent cookie so later loads skip consent.youtube.com.
  if (!/(?:^|;\s*)SOCS=/.test(document.cookie)) {
    const age = 365 * 86400;
    document.cookie = `SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg; domain=.youtube.com; path=/; max-age=${age}; secure; samesite=none`;
  }

  // Strip ad slots from player responses before the player sees them.
  const adKeys = ["adPlacements", "playerAds", "adSlots", "adBreakHeartbeatParams", "adBreakParams"];
  const strip = (obj) => {
    if (!obj || typeof obj !== "object") return;
    for (const k of adKeys) {
      if (k in obj) {
        delete obj[k];
        window.__VANISH_ADS_HIT__ = (window.__VANISH_ADS_HIT__ || 0) + 1;
      }
    }
  };
  const origParse = JSON.parse;
  JSON.parse = function (text, reviver) {
    const res = origParse.call(this, text, reviver);
    if (res && typeof res === "object" && (res.adPlacements || res.playerAds || res.adSlots)) strip(res);
    return res;
  };
  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const u = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
    const r = await origFetch.apply(this, args);
    if (u.includes("/youtubei/v1/player") || u.includes("/youtubei/v1/next")) {
      try {
        const data = await r.clone().json();
        strip(data);
        return new Response(JSON.stringify(data), { status: r.status, statusText: r.statusText, headers: r.headers });
      } catch {}
    }
    return r;
  };

  // Who paused the video? The page (our pause(), its own dialogs) calls pause(); the system
  // (Android: a phone call, another app's sound) stops the element without any call.
  const nativePause = HTMLMediaElement.prototype.pause;
  HTMLMediaElement.prototype.pause = function () {
    if (!this.paused) this.__vanishPagePause = true;
    return nativePause.call(this);
  };
  document.addEventListener(
    "pause",
    (e) => {
      const el = e.target;
      const byPage = el.__vanishPagePause;
      el.__vanishPagePause = false;
      if (el !== video()) return;
      window.__VANISH_SYS_PAUSE__ = !byPage && !el.ended && el.isConnected && el.paused;
    },
    true
  );
  document.addEventListener("play", (e) => {
    if (e.target === video()) window.__VANISH_SYS_PAUSE__ = false;
  }, true);

  const player = () => document.querySelector("#movie_player");
  const video = () => document.querySelector("video.html5-main-video") || document.querySelector("video");
  const isAd = () => {
    const p = player();
    return Boolean(
      (p && (p.classList.contains("ad-showing") || p.classList.contains("ad-interrupting"))) ||
        document.querySelector(".ytp-ad-player-overlay, .ytp-ad-module .ytp-ad-text")
    );
  };
  const resumeCtx = (v) => {
    const g = v && v.__vanishEqGraph;
    if (g && g.ctx && g.ctx.state === "suspended") g.ctx.resume().catch(() => {});
  };
  const applyLevel = (p, v, vol, muted) => {
    if (p) {
      if (muted) p.mute && p.mute();
      else p.unMute && p.unMute();
      p.setVolume && p.setVolume(vol);
    }
    if (v) {
      v.muted = muted;
      v.volume = vol / 100;
    }
  };
  const youThere = () => {
    const btn = document.querySelector(
      "ytmusic-you-there-renderer button, ytmusic-you-there-renderer #button, yt-confirm-dialog-renderer #confirm-button button, tp-yt-paper-dialog yt-button-renderer#confirm-button button"
    );
    if (btn && btn.offsetParent !== null) {
      try {
        btn.click();
      } catch {}
    }
  };

  // Delayed starts check this: a pause in between wins.
  let pauses = 0;
  // Bumped by every load, seek, play and pause: a delayed step of an older one is dropped.
  let steps = 0;
  // A call or another app took the sound: starting again is the controller's decision.
  const taken = () => Boolean(window.__VANISH_SYS_PAUSE__);
  // What the latest command asked for: slow page loads and delayed steps follow these, not the
  // values they started with.
  let will = false;
  let aim = 0;
  // A restored track waiting for play: where to start.
  let held = null;

  /** Average level (0-255) of each frequency range between neighbouring edges, in Hz. */
  const bandLevels = (g, edges) => {
    g.analyser.getByteFrequencyData(g.bins);
    const hz = g.ctx.sampleRate / g.analyser.fftSize;
    return edges.slice(1).map((to, n) => {
      const lo = Math.min(g.bins.length - 1, Math.max(1, Math.round(edges[n] / hz)));
      const hi = Math.min(g.bins.length, Math.max(lo + 1, Math.round(to / hz)));
      let sum = 0;
      for (let i = lo; i < hi; i++) sum += g.bins[i];
      return Math.round(sum / (hi - lo));
    });
  };
  const ISLAND_EDGES = [40, 160, 500, 1600, 5000, 14000];
  const LEVEL_EDGES = [40, 90, 150, 240, 380, 600, 950, 1500, 2400, 3800, 6000, 9500, 15000];

  const api = {
    /** Twelve live frequency levels (0-255) for the interface, or null when nothing sounds.
     *  Read about ten times a second while the interface is on screen, so it stays this small. */
    levels() {
      const g = window.__vanishActiveGraph;
      if (!g || !g.analyser || g.el !== video() || g.el.paused || g.ctx.state !== "running") return null;
      return bandLevels(g, LEVEL_EDGES);
    },
    /** Switch tracks inside the loaded watch page. "navigate" = caller must load the watch URL. */
    load(videoId, startSec, autoplay, vol, muted, rate) {
      const before = pauses;
      steps++;
      will = autoplay;
      aim = startSec;
      held = null;
      window.__VANISH_EXPECTED_VID__ = videoId;
      window.__VANISH_ENDED_VID__ = null;
      window._lact = Date.now();
      const p = player();
      const v = video();
      if (!p || typeof p.loadVideoById !== "function") return "navigate";
      if (autoplay) {
        p.loadVideoById({ videoId, startSeconds: startSec });
        p.playVideo && p.playVideo();
      } else if (typeof p.cueVideoById === "function") {
        p.cueVideoById({ videoId, startSeconds: startSec });
      } else {
        p.loadVideoById({ videoId, startSeconds: startSec });
        setTimeout(() => {
          if (!will && window.__VANISH_EXPECTED_VID__ === videoId && p.pauseVideo) p.pauseVideo();
        }, 200);
      }
      applyLevel(p, v, vol, muted);
      p.setPlaybackRate && p.setPlaybackRate(rate);
      if (v) {
        v.playbackRate = rate;
        resumeCtx(v);
      }
      // The player sometimes ignores loadVideoById after long sessions: check, then fall back.
      setTimeout(() => {
        if (window.__VANISH_EXPECTED_VID__ !== videoId) return;
        const vd = typeof p.getVideoData === "function" ? p.getVideoData() : null;
        const vid = vd ? vd.video_id : "";
        const cur = video();
        if (vid !== videoId) {
          location.href = `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
        } else if (autoplay && before === pauses && !taken() && cur && cur.paused && !cur.ended) {
          p.playVideo && p.playVideo();
          cur.play().catch(() => {});
        }
      }, 2400);
      return "loaded";
    },

    /** After a watch-page load: start (or hold) the expected track once the player is up. */
    async ensure(videoId, startSec, autoplay, vol, muted, rate) {
      if (!window.__VANISH_EXPECTED_VID__) window.__VANISH_EXPECTED_VID__ = videoId;
      window.__VANISH_ENDED_VID__ = null;
      will = autoplay;
      aim = startSec;
      held = !autoplay && startSec > 0.5 ? { videoId, startSec } : null;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      for (let i = 0; i < 24; i++) {
        if (window.__VANISH_EXPECTED_VID__ && window.__VANISH_EXPECTED_VID__ !== videoId) break;
        const confirmBtn = document.querySelector("ytmusic-you-there-renderer button, tp-yt-paper-dialog #button");
        if (confirmBtn) confirmBtn.click();
        const p = player();
        const v = video();
        if (v && (v.readyState >= 1 || (p && typeof p.playVideo === "function"))) {
          applyLevel(p, v, vol, muted);
          p && p.setPlaybackRate && p.setPlaybackRate(rate);
          v.playbackRate = rate;
          const off = Math.abs(v.currentTime - aim) > 2;
          if (!will) {
            if (p && typeof p.pauseVideo === "function") p.pauseVideo();
            v.pause();
            held = aim > 0.5 && (held || off) ? { videoId, startSec: aim } : null;
            if (held && v.readyState >= 1) v.currentTime = aim;
            break;
          }
          if (taken()) {
            if (aim > 0.5 && v.currentTime < 1) held = { videoId, startSec: aim };
            break;
          }
          if (aim > 0.5 && off) {
            if (p && p.seekTo) p.seekTo(aim, true);
            else v.currentTime = aim;
          }
          if (p && typeof p.playVideo === "function") p.playVideo();
          await v.play().catch(() => {});
          if (!v.paused && v.readyState >= 2) break;
        }
        await wait(160);
      }
    },

    play(vol, muted) {
      steps++;
      will = true;
      window._lact = Date.now();
      const p = player();
      const v = video();
      if (p && p.unMute && !muted) p.unMute();
      if (p && p.setVolume) p.setVolume(vol);
      const start = held && held.videoId === window.__VANISH_EXPECTED_VID__ ? held.startSec : 0;
      held = null;
      if (start && v && v.currentTime < 1) {
        if (p && p.seekTo) p.seekTo(start, true);
        else v.currentTime = start;
      }
      if (p && p.playVideo) p.playVideo();
      if (v) {
        v.muted = muted;
        v.volume = vol / 100;
        resumeCtx(v);
        v.play().catch(() => {});
      }
    },

    pause() {
      pauses++;
      steps++;
      will = false;
      const p = player();
      if (p && typeof p.pauseVideo === "function") {
        try {
          p.pauseVideo();
        } catch {}
      }
      for (const el of document.querySelectorAll("video, audio")) {
        try {
          el.pause();
        } catch {}
      }
    },

    /** Unexpected pause while the user wants music (inactivity dialog, MSE hiccup): resume. */
    resume(vol, muted) {
      window._lact = Date.now();
      const v = video();
      if (!v || v.ended) return;
      youThere();
      api.play(vol, muted);
    },

    /** Interrupted by another app: let go of the sound output, so it is silent for real. */
    release() {
      const ctx = window.__vanishAudioCtx;
      if (ctx && ctx.state === "running") ctx.suspend().catch(() => {});
    },

    seek(target, wantPlaying) {
      if (held) held.startSec = target;
      aim = target;
      const mine = ++steps;
      window._lact = Date.now();
      window.__VANISH_ENDED_VID__ = null;
      const p = player();
      const v = video();
      const dur = v && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
      const clamped = dur > 0 ? Math.min(target, Math.max(0, dur - 0.35)) : target;
      if (p && typeof p.seekTo === "function") {
        try {
          p.seekTo(clamped, true);
        } catch {}
      }
      if (!v) return;
      // The player's own seek can silently fail after long sessions: force the element.
      setTimeout(() => {
        if (mine !== steps) return;
        try {
          if (Math.abs(v.currentTime - clamped) > 2.2) v.currentTime = clamped;
          if (wantPlaying && v.paused && !v.ended && !taken()) {
            if (p && p.playVideo) p.playVideo();
            v.play().catch(() => {});
          } else if (!wantPlaying && !v.paused) {
            if (p && p.pauseVideo) p.pauseVideo();
            v.pause();
          }
        } catch {}
      }, 120);
    },

    volume(vol, muted) {
      const p = player();
      const v = video();
      if (p && p.setVolume) {
        if (vol > 0 && p.isMuted && p.isMuted()) p.unMute && p.unMute();
        p.setVolume(vol);
      }
      if (v) {
        v.muted = muted;
        v.volume = vol / 100;
      }
    },

    mute(muted) {
      const p = player();
      const v = video();
      if (p) {
        if (muted) p.mute && p.mute();
        else p.unMute && p.unMute();
      }
      if (v) v.muted = muted;
    },

    rate(r) {
      const p = player();
      const v = video();
      if (p && p.setPlaybackRate) p.setPlaybackRate(r);
      if (v) v.playbackRate = r;
    },

    /** Web Audio EQ: 10 bands + bass shelf + preamp + optional limiter, bypassed when off. */
    eq(eq) {
      const v = video();
      if (!v) return false;
      const FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
      let graph = v.__vanishEqGraph;
      if (!graph) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return false;
        // One AudioContext per page, reused if YTM swaps the <video> element.
        let ctx = window.__vanishAudioCtx;
        if (!ctx || ctx.state === "closed") {
          try {
            ctx = new AudioCtx({ latencyHint: "playback" });
          } catch {
            ctx = new AudioCtx();
          }
          window.__vanishAudioCtx = ctx;
        }
        const source = ctx.createMediaElementSource(v);
        const norm = ctx.createGain(); // loudness normalisation, driven by poll()
        const preamp = ctx.createGain();
        const bassShelf = ctx.createBiquadFilter();
        bassShelf.type = "lowshelf";
        bassShelf.frequency.value = 85;
        bassShelf.gain.value = 0;
        const filters = FREQS.map((freq, idx) => {
          const f = ctx.createBiquadFilter();
          f.type = idx === 0 ? "lowshelf" : idx === FREQS.length - 1 ? "highshelf" : "peaking";
          f.frequency.value = freq;
          f.Q.value = 1.41;
          f.gain.value = 0;
          return f;
        });
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -3;
        compressor.knee.value = 8;
        compressor.ratio.value = 12;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.18;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024; // ~47 Hz per bin: enough to tell a kick from a bass line
        analyser.smoothingTimeConstant = 0.55;
        preamp.connect(bassShelf);
        let prev = bassShelf;
        for (const f of filters) {
          prev.connect(f);
          prev = f;
        }
        graph = {
          el: v, ctx, source, norm, normTarget: 1, preamp, bassShelf, filters, compressor, analyser,
          lastFilter: prev, route: "", bins: new Uint8Array(analyser.frequencyBinCount),
        };
        v.__vanishEqGraph = graph;
      }
      // YTM can swap A -> B -> A. Each element can have only one source, so restore
      // both ends of its existing graph when it becomes the current video again.
      const previous = window.__vanishActiveGraph;
      if (previous !== graph) {
        if (previous) {
          previous.source.disconnect();
          previous.analyser.disconnect();
        }
        graph.source.connect(graph.norm);
        graph.analyser.connect(graph.ctx.destination);
        window.__vanishActiveGraph = graph;
      }
      if (graph.ctx.state === "suspended") graph.ctx.resume().catch(() => {});

      const active = Boolean(eq.enabled);
      const wantLimiter = active && Boolean(eq.limiter);
      const route = active ? (wantLimiter ? "eq+lim" : "eq") : "bypass";
      if (route !== graph.route) {
        try {
          graph.norm.disconnect();
          graph.lastFilter.disconnect();
          graph.compressor.disconnect();
          const tail = wantLimiter ? graph.compressor : graph.analyser;
          if (wantLimiter) graph.compressor.connect(graph.analyser);
          if (active) {
            graph.norm.connect(graph.preamp);
            graph.lastFilter.connect(tail);
          } else {
            graph.norm.connect(graph.analyser);
          }
          graph.route = route;
        } catch {}
      }
      const now = graph.ctx.currentTime;
      const bands = Array.isArray(eq.bands) ? eq.bands.map((b) => Number(b) || 0) : [];
      const bassDb = active ? (eq.bassBoost || 0) * 0.12 : 0;
      // Auto headroom: pull the preamp down by the largest boost (half with the limiter on).
      const maxBoost = active ? Math.max(0, bassDb, ...bands) : 0;
      const headroomDb = -maxBoost * (wantLimiter ? 0.5 : 1);
      const targetPreamp = active ? Math.pow(10, ((eq.preamp || 0) + headroomDb) / 20) : 1.0;
      graph.preamp.gain.setTargetAtTime(targetPreamp, now, 0.02);
      graph.bassShelf.gain.setTargetAtTime(bassDb, now, 0.02);
      for (let i = 0; i < graph.filters.length; i++) {
        graph.filters[i].gain.setTargetAtTime(active ? bands[i] || 0 : 0, now, 0.02);
      }
      return true;
    },

    /** One telemetry tick: player snapshot plus housekeeping (ads, media keys, idle dialog). */
    poll(desiredPlaying, desiredMuted, desiredVolume, normalize) {
      const p = player();
      // Media keys / Windows media overlay reach this page's media session. Take the actions
      // over and hand them to Vanish (re-asserted on track change: YTM re-registers then).
      const ms = navigator.mediaSession;
      if (ms && typeof ms.setActionHandler === "function") {
        const vd0 = p && typeof p.getVideoData === "function" ? p.getVideoData() : null;
        const msKey = (vd0 && vd0.video_id) || new URLSearchParams(location.search).get("v") || location.pathname;
        if (window.__VANISH_MS_VID__ !== msKey) {
          window.__VANISH_MS_VID__ = msKey;
          const q = window.__VANISH_MEDIA_ACTIONS__ || (window.__VANISH_MEDIA_ACTIONS__ = []);
          const map = { play: "play", pause: "pause", stop: "pause", nexttrack: "next_track", previoustrack: "prev_track" };
          for (const k of Object.keys(map)) {
            try {
              ms.setActionHandler(k, () => {
                if (q.length < 8) q.push(map[k]);
              });
            } catch {}
          }
        }
      }
      const v = video();
      if (desiredPlaying) {
        window._lact = Date.now();
        youThere();
      }
      // No video yet: keep queued media keys and the ad count for the next snapshot.
      if (!v) return null;
      const mediaActions =
        window.__VANISH_MEDIA_ACTIONS__ && window.__VANISH_MEDIA_ACTIONS__.length
          ? window.__VANISH_MEDIA_ACTIONS__.splice(0)
          : null;

      let adSkipped = false;
      if (p && v) {
        if (isAd()) {
          adSkipped = true;
          window.__VANISH_WAS_AD__ = true;
          v.muted = true;
          if (Number.isFinite(v.duration) && v.duration > 0) v.currentTime = v.duration;
          const skip = document.querySelector(".ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button");
          if (skip) skip.click();
        } else if (window.__VANISH_WAS_AD__) {
          window.__VANISH_WAS_AD__ = false;
          v.muted = desiredMuted;
          v.volume = desiredVolume / 100;
          if (p.unMute && !desiredMuted) p.unMute();
          if (p.setVolume) p.setVolume(desiredVolume);
        }
      }
      const adsHit = window.__VANISH_ADS_HIT__ || 0;
      window.__VANISH_ADS_HIT__ = 0;

      // Instant end detection, so YTM's own autoplay never takes over the next song.
      const markEnded = (p) => {
        if (isAd()) return false;
        const vd = p && typeof p.getVideoData === "function" ? p.getVideoData() : null;
        const vid = (vd && vd.video_id) || "";
        if (window.__VANISH_EXPECTED_VID__ && vid && vid !== window.__VANISH_EXPECTED_VID__) return false;
        window.__VANISH_ENDED_VID__ = vid || window.__VANISH_EXPECTED_VID__ || "ended";
        return true;
      };
      if (!v.__vanishEndedHooked) {
        v.__vanishEndedHooked = true;
        v.addEventListener("ended", () => {
          if (v !== video()) return;
          const current = player();
          if (!markEnded(current)) return;
          try {
            v.pause();
            if (current && current.pauseVideo) current.pauseVideo();
          } catch {}
        });
      }
      if (p && !p.__vanishStateHooked && typeof p.addEventListener === "function") {
        p.__vanishStateHooked = true;
        try {
          p.addEventListener("onStateChange", (st) => {
            if (st === 0 && p === player() && markEnded(p)) {
              try {
                if (p.pauseVideo) p.pauseVideo();
              } catch {}
            }
          });
        } catch {}
      }

      const currentTime = Number.isFinite(v.currentTime) ? v.currentTime : 0;
      const duration = Number.isFinite(v.duration) ? v.duration : 0;
      const pState = p && typeof p.getPlayerState === "function" ? p.getPlayerState() : -1;
      const isPlaying = !adSkipped && !v.paused && !v.ended && v.readyState >= 2;
      const isBuffering = !adSkipped && !v.paused && v.readyState < 3;
      const ended = !adSkipped && (Boolean(window.__VANISH_ENDED_VID__) || (duration > 3 && (v.ended || pState === 0)));
      const vData = p && typeof p.getVideoData === "function" ? p.getVideoData() : null;
      const videoId = (vData && vData.video_id) || new URLSearchParams(location.search).get("v") || "";

      let liveSpectrum = null;
      // A cached but disconnected graph needs ApplyEq just like a fresh element.
      const g = v.__vanishEqGraph === window.__vanishActiveGraph ? v.__vanishEqGraph : null;
      // Loudness normalisation: attenuate tracks YouTube reports as louder than reference.
      // Never boost (clips), and skip when YouTube already lowered the element volume itself.
      let normDb = 0;
      if (g && g.norm) {
        if (normalize && p && typeof p.getPlayerResponse === "function") {
          try {
            const resp = p.getPlayerResponse();
            const ld = Number(resp && resp.playerConfig && resp.playerConfig.audioConfig && resp.playerConfig.audioConfig.loudnessDb);
            const ytAlreadyLowered = !v.muted && desiredVolume > 5 && v.volume * 100 < desiredVolume - 3;
            if (Number.isFinite(ld) && ld > 0 && !ytAlreadyLowered) normDb = -Math.min(12, ld);
          } catch {}
        }
        const target = Math.pow(10, normDb / 20);
        if (g.normTarget !== target) {
          g.normTarget = target;
          try {
            g.norm.gain.setTargetAtTime(target, g.ctx.currentTime, 0.25);
          } catch {}
        }
      }
      if (g && g.analyser && isPlaying) {
        if (g.ctx.state === "suspended") g.ctx.resume().catch(() => {});
        // Quiet music is still music: report what is there, down to silence.
        liveSpectrum = bandLevels(g, ISLAND_EDGES).map((v) => Math.min(0.98, Number((v / 215).toFixed(3))));
      }

      return {
        currentTime, duration, isPlaying, isBuffering, paused: Boolean(v.paused), ended, adSkipped, adsHit,
        videoId, hasEq: Boolean(g), liveSpectrum, mediaActions,
        systemPause: Boolean(window.__VANISH_SYS_PAUSE__) && Boolean(v.paused),
      };
    },
  };

  Object.defineProperty(window, "__vanish", { value: Object.freeze(api), configurable: false, writable: false });
})();
