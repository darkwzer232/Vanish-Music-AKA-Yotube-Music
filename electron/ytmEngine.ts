import { app, BrowserWindow, session, type Session } from "electron";
import path from "node:path";
import type { EqualizerConfig } from "./types";

export const YTM_PARTITION = "persist:ytm";

const AD_BLOCK_URLS = [
  "*://*.doubleclick.net/*",
  "*://*.googlesyndication.com/*",
  "*://*.googleadservices.com/*",
  "*://*.google-analytics.com/*",
  "*://music.youtube.com/pagead/*",
  "*://www.youtube.com/pagead/*",
  "*://music.youtube.com/api/stats/ads*",
  "*://www.youtube.com/api/stats/ads*",
  "*://music.youtube.com/ptracking*",
  "*://www.youtube.com/ptracking*",
  "*://*.youtube.com/get_midroll_info*",
];

// Exact real Chrome UA matching the bundled Electron Chromium version (no Electron/app tokens, no Firefox mismatch!)
export function buildCleanChromeUA(): string {
  const chromeVer = process.versions.chrome || "134.0.6998.205";
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVer} Safari/537.36`;
}

export interface YtmTelemetry {
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  isBuffering: boolean;
  volume: number;
  muted: boolean;
  spectrum: number[];
  ended: boolean;
  adSkipped: boolean;
}

interface PendingTrack {
  videoId: string;
  startSec: number;
  autoplay: boolean;
}

// Telemetry probe installed ONCE per page load, then invoked with a ~60-byte call each tick
// (previously ~5 KB of fresh JS was sent & compiled by V8 every 450 ms).
const POLL_FN_SOURCE = `
  window.__vanishPoll = function (desiredPlaying, desiredMuted, desiredVolume, normalize) {
                const p = document.querySelector('#movie_player');

                // Windows media keys / SMTC overlay talk to this page's media session. YTM's own
                // handlers would skip inside YTM's queue and desync the app, so we take them over
                // and hand the action to Vanish (re-asserted every tick: YTM re-registers on track change).
                const ms = navigator.mediaSession;
                if (ms && typeof ms.setActionHandler === 'function') {
                  const q = window.__VANISH_MEDIA_ACTIONS__ || (window.__VANISH_MEDIA_ACTIONS__ = []);
                  const map = { play: 'play', pause: 'pause', stop: 'pause', nexttrack: 'next_track', previoustrack: 'prev_track' };
                  for (const k of Object.keys(map)) {
                    try { ms.setActionHandler(k, () => { if (q.length < 8) q.push(map[k]); }); } catch {}
                  }
                }
                const mediaActions = window.__VANISH_MEDIA_ACTIONS__ && window.__VANISH_MEDIA_ACTIONS__.length
                  ? window.__VANISH_MEDIA_ACTIONS__.splice(0)
                  : null;
                const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
                const checkAd = () => Boolean(
                  (p && (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting'))) ||
                  document.querySelector('.ytp-ad-player-overlay, .ytp-ad-module .ytp-ad-text')
                );

                // Keep YouTube Music's inactivity timer alive & auto-dismiss "Are you still listening?" dialogs
                if (desiredPlaying) {
                  window._lact = Date.now();
                  const youThereBtn = document.querySelector(
                    'ytmusic-you-there-renderer button, ytmusic-you-there-renderer #button, yt-confirm-dialog-renderer #confirm-button button, tp-yt-paper-dialog yt-button-renderer#confirm-button button'
                  );
                  if (youThereBtn && youThereBtn.offsetParent !== null) {
                    try { youThereBtn.click(); } catch {}
                  }
                }

                let adSkipped = false;
                if (p && v) {
                  if (checkAd()) {
                    adSkipped = true;
                    window.__VANISH_WAS_AD__ = true;
                    v.muted = true;
                    if (Number.isFinite(v.duration) && v.duration > 0) v.currentTime = v.duration;
                    const skip = document.querySelector('.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button');
                    if (skip) skip.click();
                  } else if (window.__VANISH_WAS_AD__) {
                    // Restore user volume/mute immediately after an ad finishes!
                    window.__VANISH_WAS_AD__ = false;
                    v.muted = desiredMuted;
                    v.volume = desiredVolume / 100;
                    if (p.unMute && !desiredMuted) p.unMute();
                    if (p.setVolume) p.setVolume(desiredVolume);
                  }
                }
                const adsHit = window.__VANISH_ADS_HIT__ || 0;
                window.__VANISH_ADS_HIT__ = 0;
                if (!v) return null;

                // Attach instant DOM ended & player state listeners (ad-safe!) so YTM web autoplay never hijacks the next song
                if (!v.__vanishEndedHooked) {
                  v.__vanishEndedHooked = true;
                  v.addEventListener('ended', () => {
                    if (checkAd()) return;
                    const vd = p && typeof p.getVideoData === 'function' ? p.getVideoData() : null;
                    const vid = (vd && vd.video_id) || '';
                    if (window.__VANISH_EXPECTED_VID__ && vid && vid !== window.__VANISH_EXPECTED_VID__) return;
                    window.__VANISH_ENDED_VID__ = vid || window.__VANISH_EXPECTED_VID__ || 'ended';
                    try { v.pause(); if (p && p.pauseVideo) p.pauseVideo(); } catch {}
                  });
                }
                if (p && !p.__vanishStateHooked && typeof p.addEventListener === 'function') {
                  p.__vanishStateHooked = true;
                  try {
                    p.addEventListener('onStateChange', (st) => {
                      if (st === 0 && !checkAd()) {
                        const vd = typeof p.getVideoData === 'function' ? p.getVideoData() : null;
                        const vid = (vd && vd.video_id) || '';
                        if (window.__VANISH_EXPECTED_VID__ && vid && vid !== window.__VANISH_EXPECTED_VID__) return;
                        window.__VANISH_ENDED_VID__ = vid || window.__VANISH_EXPECTED_VID__ || 'ended';
                        try { if (p.pauseVideo) p.pauseVideo(); } catch {}
                      }
                    });
                  } catch {}
                }

                const currentTime = Number.isFinite(v.currentTime) ? v.currentTime : 0;
                const duration = Number.isFinite(v.duration) ? v.duration : 0;
                const pState = p && typeof p.getPlayerState === 'function' ? p.getPlayerState() : -1;
                const isPlaying = !adSkipped && !v.paused && !v.ended && v.readyState >= 2;
                const isBuffering = !adSkipped && !v.paused && v.readyState < 3;
                const endedEvent = Boolean(window.__VANISH_ENDED_VID__);
                const ended = !adSkipped && (endedEvent || (duration > 3 && (v.ended || pState === 0)));
                const vData = p && typeof p.getVideoData === 'function' ? p.getVideoData() : null;
                const actualVideoId = (vData && vData.video_id) || new URLSearchParams(window.location.search).get('v') || '';

                // Keep Web Audio EQ graph running if audio device switch suspended AudioContext
                let liveSpectrum = null;
                const g = v.__vanishEqGraph;
                // Loudness normalization: YouTube reports how many dB a track is above its reference.
                // Attenuate only (never boost: boosting clips). Skip when YouTube already lowered the
                // element volume itself ("stable volume"), so tracks are not normalized twice.
                let normDb = 0;
                if (g && g.norm) {
                  if (normalize && p && typeof p.getPlayerResponse === 'function') {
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
                    try { g.norm.gain.setTargetAtTime(target, g.ctx.currentTime, 0.25); } catch {}
                  }
                }
                if (g && g.analyser) {
                  if (isPlaying && g.ctx.state === 'suspended') {
                    g.ctx.resume().catch(() => {});
                  }
                  if (isPlaying) {
                    g.analyser.getByteFrequencyData(g.bins);
                    const ranges = [[1, 3], [3, 7], [7, 14], [14, 26], [26, 46]];
                    const bands = ranges.map(([lo, hi]) => {
                      let sum = 0;
                      for (let i = lo; i < Math.min(hi, g.bins.length); i++) sum += g.bins[i];
                      const avg = sum / Math.max(1, Math.min(hi, g.bins.length) - lo);
                      return Math.max(0.14, Math.min(0.98, Number((avg / 215).toFixed(3))));
                    });
                    if (bands.some((b) => b > 0.17)) liveSpectrum = bands;
                  }
                }

                return {
                  currentTime,
                  duration,
                  isPlaying,
                  isBuffering,
                  paused: Boolean(v.paused),
                  pState,
                  volume: Math.round(v.volume * 100),
                  muted: v.muted,
                  ended,
                  adSkipped,
                  adsHit,
                  videoId: actualVideoId,
                  hasEq: Boolean(g),
                  liveSpectrum,
                  mediaActions,
                  normDb
                };
  };
`;

export class YtmChromiumEngine {
  public readonly ytmSession: Session;
  public readonly cleanChromeUA: string;

  private engineWin: BrowserWindow | null = null;
  private authWin: BrowserWindow | null = null;
  private isQuitting = false;
  private memorySaver = false;

  private desiredVolume = 75;
  private desiredMuted = false;
  private desiredRate = 1.0;
  private desiredPlaying = false;
  private unexpectedPauseTicks = 0;
  private lastUserToggleAt = 0;
  private lastSeekAt = 0;
  private lastSeekTarget = 0;
  private equalizer: EqualizerConfig = {
    enabled: false,
    preset: "flat",
    preamp: 0,
    bassBoost: 0,
    limiter: true,
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
  private pendingTrack: PendingTrack | null = null;
  private confirmedVideoId = "";
  private playSeq = 0;
  private verifyTimer: NodeJS.Timeout | null = null;
  private lastEndedKey = "";
  private lastTrackSwitchAt = 0;
  private pollTimer: NodeJS.Timeout | null = null;
  private engineReady = false;
  private authHandled = false;
  private ensureInFlightKey = "";

  private onAdBlocked: () => void;
  private onAuthCompleted: () => void;
  private onTelemetry: (data: YtmTelemetry) => void;
  private onEnded: () => void;
  private onReady: () => void;
  private onMediaAction?: (action: string) => void;
  private normalizeLoudness = true;

  constructor(callbacks: {
    onAdBlocked: () => void;
    onAuthCompleted: () => void;
    onTelemetry: (data: YtmTelemetry) => void;
    onEnded: () => void;
    onReady: () => void;
    onMediaAction?: (action: string) => void;
  }) {
    this.onAdBlocked = callbacks.onAdBlocked;
    this.onAuthCompleted = callbacks.onAuthCompleted;
    this.onTelemetry = callbacks.onTelemetry;
    this.onEnded = callbacks.onEnded;
    this.onReady = callbacks.onReady;
    this.onMediaAction = callbacks.onMediaAction;

    this.cleanChromeUA = buildCleanChromeUA();
    app.userAgentFallback = this.cleanChromeUA;
    this.ytmSession = session.fromPartition(YTM_PARTITION);
    this.configureSession();
  }

  private configureSession() {
    this.ytmSession.setUserAgent(this.cleanChromeUA);

    // 1. Network-layer Chromium Ad Blocker
    this.ytmSession.webRequest.onBeforeRequest({ urls: AD_BLOCK_URLS }, (_details, callback) => {
      this.onAdBlocked();
      callback({ cancel: true });
    });

    // 2. Inject exact matching Google Chrome User-Agent + Client Hints (Sec-CH-UA)
    const chromeVer = process.versions.chrome || "134.0.6998.205";
    const major = chromeVer.split(".")[0] || "134";
    this.ytmSession.webRequest.onBeforeSendHeaders(
      {
        urls: [
          "https://music.youtube.com/*",
          "https://*.youtube.com/*",
          "https://accounts.google.com/*",
          "https://*.google.com/*",
        ],
      },
      (details, callback) => {
        const headers = { ...details.requestHeaders };
        headers["User-Agent"] = this.cleanChromeUA;
        headers["Sec-CH-UA"] = `"Google Chrome";v="${major}", "Chromium";v="${major}", "Not:A-Brand";v="24"`;
        headers["Sec-CH-UA-Mobile"] = "?0";
        headers["Sec-CH-UA-Platform"] = '"Windows"';
        headers["Sec-CH-UA-Full-Version-List"] = `"Google Chrome";v="${chromeVer}", "Chromium";v="${chromeVer}", "Not:A-Brand";v="24.0.0.0"`;
        callback({ requestHeaders: headers });
      }
    );
  }

  // Pre-seed EU/GDPR consent cookies so hidden YTM engine in EU/Poland is never trapped on consent.youtube.com
  private async seedEuConsentCookies() {
    const existing = await this.ytmSession.cookies.get({
      url: "https://music.youtube.com",
      name: "SOCS",
    });
    if (existing.length > 0) return;

    const expiry = Math.floor(Date.now() / 1000) + 365 * 86400;
    const cookiesToSeed = [
      {
        url: "https://youtube.com",
        domain: ".youtube.com",
        name: "SOCS",
        value: "CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg",
        path: "/",
        secure: true,
        sameSite: "no_restriction" as const,
        expirationDate: expiry,
      },
      {
        url: "https://youtube.com",
        domain: ".youtube.com",
        name: "CONSENT",
        value: "YES+cb.20260101-01-p0.en+FX+999",
        path: "/",
        secure: true,
        sameSite: "no_restriction" as const,
        expirationDate: expiry,
      },
    ];

    for (const c of cookiesToSeed) {
      try {
        await this.ytmSession.cookies.set(c);
      } catch {
        // non-fatal
      }
    }
  }

  public async initHiddenPlayer(warmupVideoId?: string) {
    await this.seedEuConsentCookies();
    if (this.engineWin && !this.engineWin.isDestroyed()) return;

    // Pre-warm on user's last session track (paused & muted) if available, otherwise clean YTM home
    // Never seed with a random livestream so an unrelated track can never accidentally play!
    if (warmupVideoId && !this.pendingTrack) {
      this.pendingTrack = { videoId: warmupVideoId, startSec: 0, autoplay: false };
    }

    this.engineWin = new BrowserWindow({
      width: 1024,
      height: 680,
      show: false,
      skipTaskbar: true,
      webPreferences: {
        partition: YTM_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        autoplayPolicy: "no-user-gesture-required",
      },
    });

    // Keep muted until user explicitly triggers playback so pre-warming is 100% silent
    this.engineWin.webContents.setAudioMuted(true);
    this.engineWin.webContents.setUserAgent(this.cleanChromeUA);

    this.engineWin.on("close", (e) => {
      if (!this.isQuitting) {
        e.preventDefault();
        this.engineWin?.hide();
      }
    });

    this.engineWin.webContents.on("dom-ready", () => {
      void this.onEnginePageReady();
    });

    this.engineWin.webContents.on("did-finish-load", () => {
      void this.onEnginePageReady();
    });

    // Auto-recover if Chromium's hidden audio renderer ever crashes after hours of background use
    this.engineWin.webContents.on("render-process-gone", () => {
      if (this.isQuitting) return;
      const resumeTrack = this.pendingTrack;
      try {
        if (this.engineWin && !this.engineWin.isDestroyed()) this.engineWin.destroy();
      } catch {
        // ignore
      }
      this.engineWin = null;
      setTimeout(() => {
        if (this.isQuitting) return;
        void this.initHiddenPlayer(resumeTrack?.videoId).then(() => {
          if (resumeTrack && this.desiredPlaying) {
            void this.playTrack(resumeTrack.videoId, resumeTrack.startSec, true);
          }
        });
      }, 600);
    });

    const initialUrl = warmupVideoId
      ? `https://music.youtube.com/watch?v=${encodeURIComponent(warmupVideoId)}`
      : "https://music.youtube.com/";
    void this.engineWin.loadURL(initialUrl, {
      userAgent: this.cleanChromeUA,
    });

    this.startTelemetryLoop();
  }

  private async onEnginePageReady() {
    if (!this.engineWin || this.engineWin.isDestroyed()) return;
    const url = this.engineWin.webContents.getURL();

    // Auto-accept EU consent screen if Google ever redirects to consent.youtube.com
    if (url.includes("consent.youtube.com") || url.includes("consent.google.com")) {
      try {
        await this.engineWin.webContents.executeJavaScript(`
          (() => {
            const btn = document.querySelector(
              'form[action*="consent"] button[type="submit"], button[aria-label*="Accept"], button[aria-label*="Zaakceptuj"], button[aria-label*="Принять"], form button'
            );
            if (btn) btn.click();
          })();
        `);
      } catch {
        // ignore
      }
      return;
    }

    if (!url.includes("music.youtube.com")) return;

    // Install CSP-exempt player ad-stripper directly in main world via executeJavaScript
    try {
      await this.engineWin.webContents.executeJavaScript(`
        (() => {
          if (window.__VANISH_HOOKED__) return;
          window.__VANISH_HOOKED__ = true;
          const adKeys = ["adPlacements","playerAds","adSlots","adBreakHeartbeatParams","adBreakParams"];
          const strip = (obj) => {
            if (!obj || typeof obj !== "object") return;
            for (const k of adKeys) {
              if (k in obj) { delete obj[k]; window.__VANISH_ADS_HIT__ = (window.__VANISH_ADS_HIT__ || 0) + 1; }
            }
          };
          const origParse = JSON.parse;
          JSON.parse = function(text, reviver) {
            const res = origParse.call(this, text, reviver);
            if (res && typeof res === "object" && (res.adPlacements || res.playerAds || res.adSlots)) strip(res);
            return res;
          };
          const origFetch = window.fetch;
          window.fetch = async function(...args) {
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
        })();
      `);
    } catch {
      // ignore transient navigation errors
    }

    if (!this.engineReady) {
      this.engineReady = true;
      this.onReady();
    }

    // If a track was requested and we navigated to /watch?v=..., ensure it starts playing cleanly!
    if (this.pendingTrack && url.includes(`v=${this.pendingTrack.videoId}`)) {
      const target = this.pendingTrack;
      void this.ensureWatchPlayback(target);
    }
  }

  private async ensureWatchPlayback(target: PendingTrack) {
    if (!this.engineWin || this.engineWin.isDestroyed()) return;
    // dom-ready and did-finish-load both fire for one navigation: run the 4s start-up loop once
    const key = `${target.videoId}_${this.playSeq}`;
    if (this.ensureInFlightKey === key) return;
    this.ensureInFlightKey = key;
    try {
      await this.ensureWatchPlaybackInner(target);
    } finally {
      if (this.ensureInFlightKey === key) this.ensureInFlightKey = "";
    }
  }

  private async ensureWatchPlaybackInner(target: PendingTrack) {
    if (!this.engineWin || this.engineWin.isDestroyed()) return;
    const vol = this.desiredVolume;
    const muted = this.desiredMuted;
    const rate = this.desiredRate;

    try {
      await this.engineWin.webContents.executeJavaScript(`
        (async () => {
          const expectedId = ${JSON.stringify(target.videoId)};
          if (!window.__VANISH_EXPECTED_VID__) window.__VANISH_EXPECTED_VID__ = expectedId;
          window.__VANISH_ENDED_VID__ = null;
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          for (let i = 0; i < 24; i++) {
            if (window.__VANISH_EXPECTED_VID__ && window.__VANISH_EXPECTED_VID__ !== expectedId) break;
            // Dismiss "Are you still listening?" or promo dialogs if present
            const confirmBtn = document.querySelector('ytmusic-you-there-renderer button, tp-yt-paper-dialog #button');
            if (confirmBtn) confirmBtn.click();

            const p = document.querySelector('#movie_player');
            const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
            if (v && (v.readyState >= 1 || (p && typeof p.playVideo === 'function'))) {
              if (!${target.autoplay}) {
                if (p && typeof p.pauseVideo === 'function') p.pauseVideo();
                v.pause();
                break;
              }
              if (p && typeof p.setVolume === 'function') {
                if (${muted}) p.mute && p.mute();
                else p.unMute && p.unMute();
                p.setVolume(${vol});
                p.setPlaybackRate && p.setPlaybackRate(${rate});
              }
              v.muted = ${muted};
              v.volume = ${vol} / 100;
              v.playbackRate = ${rate};
              if (${target.startSec} > 0.5 && Math.abs(v.currentTime - ${target.startSec}) > 2) {
                if (p && p.seekTo) p.seekTo(${target.startSec}, true);
                else v.currentTime = ${target.startSec};
              }
              if (p && typeof p.playVideo === 'function') p.playVideo();
              await v.play().catch(() => {});
              if (!v.paused && v.readyState >= 2) break;
            }
            await wait(160);
          }
        })();
      `);
      await this.applyEqualizerToPage();
    } catch {
      // ignore navigation abort
    }
  }

  public async setEqualizer(eq: EqualizerConfig) {
    this.equalizer = {
      enabled: Boolean(eq.enabled),
      preset: eq.preset || "custom",
      preamp: Math.max(-12, Math.min(12, Number(eq.preamp) || 0)),
      bassBoost: Math.max(0, Math.min(100, Number(eq.bassBoost) || 0)),
      limiter: Boolean(eq.limiter),
      bands: Array.from({ length: 10 }, (_, i) =>
        Math.max(-12, Math.min(12, Number(eq.bands?.[i]) || 0))
      ),
    };
    await this.applyEqualizerToPage();
  }

  public async applyEqualizerToPage(): Promise<{ attached: boolean; state: string; bands: number } | null> {
    if (!this.engineWin || this.engineWin.isDestroyed()) return null;
    const url = this.engineWin.webContents.getURL();
    if (!url.includes("music.youtube.com")) return null;

    const eqJson = JSON.stringify(this.equalizer);
    try {
      return await this.engineWin.webContents.executeJavaScript(`
        (() => {
          const eq = ${eqJson};
          const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
          if (!v) return null;

          const FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
          let graph = v.__vanishEqGraph;
          if (!graph) {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return null;
            // ONE AudioContext per page. If YTM ever swaps the <video> element we reuse it
            // instead of leaking a new context (Chromium caps live contexts) per element.
            // latencyHint 'playback' = bigger render quantum -> fewer wakeups, less CPU for music.
            let ctx = window.__vanishAudioCtx;
            if (!ctx || ctx.state === 'closed') {
              try { ctx = new AudioCtx({ latencyHint: 'playback' }); } catch { ctx = new AudioCtx(); }
              window.__vanishAudioCtx = ctx;
            }
            const prevGraph = window.__vanishActiveGraph;
            if (prevGraph && prevGraph.el !== v) {
              try { prevGraph.source.disconnect(); prevGraph.analyser.disconnect(); } catch {}
            }

            const source = ctx.createMediaElementSource(v);
            const norm = ctx.createGain(); // loudness normalization, driven by __vanishPoll
            source.connect(norm);
            const preamp = ctx.createGain();
            const bassShelf = ctx.createBiquadFilter();
            bassShelf.type = 'lowshelf';
            bassShelf.frequency.value = 85;
            bassShelf.gain.value = 0;

            const filters = FREQS.map((freq, idx) => {
              const f = ctx.createBiquadFilter();
              f.type = idx === 0 ? 'lowshelf' : idx === FREQS.length - 1 ? 'highshelf' : 'peaking';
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
            analyser.fftSize = 128;
            analyser.smoothingTimeConstant = 0.72;

            // Fixed internal EQ chain; the entry/exit routing is decided below
            preamp.connect(bassShelf);
            let prev = bassShelf;
            for (const f of filters) {
              prev.connect(f);
              prev = f;
            }
            analyser.connect(ctx.destination);

            graph = {
              el: v,
              ctx,
              source,
              norm,
              normTarget: 1,
              preamp,
              bassShelf,
              filters,
              compressor,
              analyser,
              lastFilter: prev,
              route: '',
              bins: new Uint8Array(analyser.frequencyBinCount),
            };
            v.__vanishEqGraph = graph;
            window.__vanishActiveGraph = graph;
          }

          if (graph.ctx.state === 'suspended') {
            graph.ctx.resume().catch(() => {});
          }

          const active = Boolean(eq.enabled);
          const wantLimiter = active && Boolean(eq.limiter);

          // Routing: when the EQ is OFF the signal skips all 11 biquads + compressor entirely
          // (source -> analyser -> out). Before, audio was always filtered through 11 nodes at 0 dB.
          const route = active ? (wantLimiter ? 'eq+lim' : 'eq') : 'bypass';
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

          // Auto headroom: positive band boosts drive the signal past 0 dBFS and clip.
          // Pull the preamp down by the largest boost (half of it when the limiter catches peaks).
          const maxBoost = active ? Math.max(0, bassDb, ...bands) : 0;
          const headroomDb = -maxBoost * (wantLimiter ? 0.5 : 1);
          const targetPreamp = active ? Math.pow(10, ((eq.preamp || 0) + headroomDb) / 20) : 1.0;
          graph.preamp.gain.setTargetAtTime(targetPreamp, now, 0.02);
          graph.bassShelf.gain.setTargetAtTime(bassDb, now, 0.02);

          for (let i = 0; i < graph.filters.length; i++) {
            const gainDb = active ? (bands[i] || 0) : 0;
            graph.filters[i].gain.setTargetAtTime(gainDb, now, 0.02);
          }

          return { attached: true, state: graph.ctx.state, bands: graph.filters.length };
        })();
      `);
    } catch {
      return null;
    }
  }

  public async playTrack(videoId: string, startSec = 0, autoplay = true) {
    if (!this.engineWin || this.engineWin.isDestroyed()) {
      await this.initHiddenPlayer();
    }
    if (!this.engineWin || this.engineWin.isDestroyed()) return;

    this.playSeq += 1;
    const mySeq = this.playSeq;
    if (this.verifyTimer) {
      clearTimeout(this.verifyTimer);
      this.verifyTimer = null;
    }
    this.confirmedVideoId = "";
    this.lastEndedKey = "";
    this.unexpectedPauseTicks = 0;
    this.desiredPlaying = Boolean(autoplay);
    this.lastTrackSwitchAt = Date.now();
    this.pendingTrack = { videoId, startSec, autoplay };
    this.engineWin.webContents.setAudioMuted(this.desiredMuted);

    const currentUrl = this.engineWin.webContents.getURL();
    if (currentUrl.includes("music.youtube.com/watch")) {
      try {
        const result = await this.engineWin.webContents.executeJavaScript(`
          (() => {
            window.__VANISH_EXPECTED_VID__ = ${JSON.stringify(videoId)};
            window.__VANISH_ENDED_VID__ = null;
            window._lact = Date.now();
            const p = document.querySelector('#movie_player');
            const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
            if (p && typeof p.loadVideoById === 'function') {
              if (${autoplay}) {
                p.loadVideoById({ videoId: ${JSON.stringify(videoId)}, startSeconds: ${Number(startSec || 0)} });
                p.playVideo && p.playVideo();
              } else if (typeof p.cueVideoById === 'function') {
                p.cueVideoById({ videoId: ${JSON.stringify(videoId)}, startSeconds: ${Number(startSec || 0)} });
              } else {
                p.loadVideoById({ videoId: ${JSON.stringify(videoId)}, startSeconds: ${Number(startSec || 0)} });
                setTimeout(() => p.pauseVideo && p.pauseVideo(), 200);
              }
              if (${this.desiredMuted}) p.mute && p.mute();
              else p.unMute && p.unMute();
              p.setVolume && p.setVolume(${this.desiredVolume});
              p.setPlaybackRate && p.setPlaybackRate(${this.desiredRate});
              if (v) {
                v.muted = ${this.desiredMuted};
                v.volume = ${this.desiredVolume} / 100;
                v.playbackRate = ${this.desiredRate};
                if (v.__vanishEqGraph && v.__vanishEqGraph.ctx && v.__vanishEqGraph.ctx.state === 'suspended') {
                  v.__vanishEqGraph.ctx.resume().catch(() => {});
                }
              }
              return 'loaded';
            }
            return 'navigate';
          })();
        `);
        if (result === "loaded") {
          void this.applyEqualizerToPage();
          // Strict verification: ensure #movie_player switched to the exact videoId AND actually started playing.
          this.verifyTimer = setTimeout(async () => {
            if (mySeq !== this.playSeq || !this.engineWin || this.engineWin.isDestroyed()) return;
            try {
              const check = await this.engineWin.webContents.executeJavaScript(`
                (() => {
                  const p = document.querySelector('#movie_player');
                  const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
                  const vd = p && typeof p.getVideoData === 'function' ? p.getVideoData() : null;
                  const vid = vd ? vd.video_id : '';
                  const paused = Boolean(v && v.paused);
                  if (vid === ${JSON.stringify(videoId)} && ${Boolean(autoplay)} && paused && v && !v.ended) {
                    if (p && p.playVideo) p.playVideo();
                    v.play().catch(() => {});
                  }
                  return { vid, paused };
                })();
              `);
              if (mySeq !== this.playSeq) return;
              if (check && check.vid === videoId) {
                this.confirmedVideoId = videoId;
              } else if (!check || check.vid !== videoId) {
                const watchUrl = `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
                void this.engineWin.loadURL(watchUrl, { userAgent: this.cleanChromeUA });
              }
            } catch {
              // ignore
            }
          }, 2400);
          return;
        }
      } catch {
        // fallback to full watch navigation below
      }
    }

    // Load the YouTube Music watch page directly (guaranteed to mount #movie_player & <video> with exact videoId!)
    const watchUrl = `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    void this.engineWin.loadURL(watchUrl, { userAgent: this.cleanChromeUA });
  }

  private async execSafe<T = any>(code: string, timeoutMs = 2500): Promise<T | null> {
    if (!this.engineWin || this.engineWin.isDestroyed()) return null;
    let timer: NodeJS.Timeout | null = null;
    try {
      const execPromise = this.engineWin.webContents.executeJavaScript(code) as Promise<T>;
      const timeoutPromise = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      });
      return await Promise.race([execPromise, timeoutPromise]);
    } catch {
      return null;
    } finally {
      // Always release the race timer (previously one 2.5s timer leaked per telemetry tick)
      if (timer) clearTimeout(timer);
    }
  }

  public async play() {
    this.desiredPlaying = true;
    this.lastUserToggleAt = Date.now();
    this.unexpectedPauseTicks = 0;
    if (!this.engineWin || this.engineWin.isDestroyed()) {
      await this.initHiddenPlayer(this.pendingTrack?.videoId);
    }
    if (!this.engineWin || this.engineWin.isDestroyed()) return;
    this.engineWin.webContents.setAudioMuted(this.desiredMuted);
    const url = this.engineWin.webContents.getURL();
    if (this.pendingTrack && !url.includes("music.youtube.com/watch")) {
      await this.playTrack(this.pendingTrack.videoId, this.pendingTrack.startSec, true);
      return;
    }
    if (this.pendingTrack) this.pendingTrack.autoplay = true;
    await this.execSafe(`
      (() => {
        window._lact = Date.now();
        window.__VANISH_USER_PAUSED__ = false;
        const p = document.querySelector('#movie_player');
        const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
        if (p && p.unMute && !${this.desiredMuted}) p.unMute();
        if (p && p.setVolume) p.setVolume(${this.desiredVolume});
        if (p && p.playVideo) p.playVideo();
        if (v) {
          v.muted = ${this.desiredMuted};
          v.volume = ${this.desiredVolume} / 100;
          if (v.__vanishEqGraph && v.__vanishEqGraph.ctx && v.__vanishEqGraph.ctx.state === 'suspended') {
            v.__vanishEqGraph.ctx.resume().catch(() => {});
          }
          v.play().catch(() => {});
        }
      })();
    `);
  }

  public async pause() {
    this.desiredPlaying = false;
    this.lastUserToggleAt = Date.now();
    this.unexpectedPauseTicks = 0;
    if (this.pendingTrack) this.pendingTrack.autoplay = false;
    if (!this.engineWin || this.engineWin.isDestroyed()) return;
    await this.execSafe(`
      (() => {
        window.__VANISH_USER_PAUSED__ = true;
        const p = document.querySelector('#movie_player');
        if (p && typeof p.pauseVideo === 'function') {
          try { p.pauseVideo(); } catch {}
        }
        for (const el of document.querySelectorAll('video, audio')) {
          try { el.pause(); } catch {}
        }
      })();
    `);
  }

  public async seekTo(sec: number) {
    const target = Math.max(0, Number(sec) || 0);
    this.lastSeekAt = Date.now();
    this.lastSeekTarget = target;
    // Re-arm end-of-track detection: without this, "repeat one" (seekTo(0) after ended)
    // never fired onEnded a second time because endKey stayed identical -> playback froze.
    this.lastEndedKey = "";
    if (this.pendingTrack) this.pendingTrack.startSec = target;
    if (!this.engineWin || this.engineWin.isDestroyed()) return;
    const url = this.engineWin.webContents.getURL();
    if (this.pendingTrack && !url.includes("music.youtube.com/watch")) {
      await this.playTrack(this.pendingTrack.videoId, target, this.desiredPlaying);
      return;
    }
    await this.execSafe(`
      (() => {
        window._lact = Date.now();
        window.__VANISH_ENDED_VID__ = null;
        const p = document.querySelector('#movie_player');
        const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
        const dur = v && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
        const clamped = dur > 0 ? Math.min(${target}, Math.max(0, dur - 0.35)) : ${target};
        if (p && typeof p.seekTo === 'function') {
          try { p.seekTo(clamped, true); } catch {}
        }
        if (v) {
          // Verify #movie_player seek took effect; if not (common after long SPA sessions), force native HTML5 video seek!
          setTimeout(() => {
            try {
              if (Math.abs(v.currentTime - clamped) > 2.2) {
                v.currentTime = clamped;
              }
              if (${this.desiredPlaying} && v.paused && !v.ended) {
                if (p && p.playVideo) p.playVideo();
                v.play().catch(() => {});
              } else if (!${this.desiredPlaying} && !v.paused) {
                if (p && p.pauseVideo) p.pauseVideo();
                v.pause();
              }
            } catch {}
          }, 120);
        }
      })();
    `);
  }

  public async setVolume(vol: number) {
    this.desiredVolume = Math.max(0, Math.min(100, Math.round(vol)));
    this.desiredMuted = this.desiredVolume === 0;
    if (!this.engineWin || this.engineWin.isDestroyed()) return;
    this.engineWin.webContents.setAudioMuted(this.desiredMuted);
    try {
      await this.engineWin.webContents.executeJavaScript(`
        (() => {
          const p = document.querySelector('#movie_player');
          const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
          if (p && p.setVolume) {
            if (${this.desiredVolume} > 0 && p.isMuted && p.isMuted()) p.unMute && p.unMute();
            p.setVolume(${this.desiredVolume});
          }
          if (v) {
            v.muted = ${this.desiredMuted};
            v.volume = ${this.desiredVolume} / 100;
          }
        })();
      `);
    } catch {
      // ignore
    }
  }

  public async setMuted(muted: boolean) {
    this.desiredMuted = Boolean(muted);
    if (!this.engineWin || this.engineWin.isDestroyed()) return;
    this.engineWin.webContents.setAudioMuted(this.desiredMuted);
    try {
      await this.engineWin.webContents.executeJavaScript(`
        (() => {
          const p = document.querySelector('#movie_player');
          const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
          if (p) { if (${this.desiredMuted}) p.mute && p.mute(); else p.unMute && p.unMute(); }
          if (v) v.muted = ${this.desiredMuted};
        })();
      `);
    } catch {
      // ignore
    }
  }

  public async setRate(rate: number) {
    this.desiredRate = Math.max(0.5, Math.min(2.0, Number(rate) || 1.0));
    if (!this.engineWin || this.engineWin.isDestroyed()) return;
    try {
      await this.engineWin.webContents.executeJavaScript(`
        (() => {
          const p = document.querySelector('#movie_player');
          const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
          if (p && p.setPlaybackRate) p.setPlaybackRate(${this.desiredRate});
          if (v) v.playbackRate = ${this.desiredRate};
        })();
      `);
    } catch {
      // ignore
    }
  }

  public setMemorySaver(enabled: boolean) {
    this.memorySaver = Boolean(enabled);
  }

  private async resumeUnexpectedPause() {
    if (!this.desiredPlaying || !this.engineWin || this.engineWin.isDestroyed()) return;
    try {
      await this.engineWin.webContents.executeJavaScript(`
        (() => {
          window._lact = Date.now();
          const p = document.querySelector('#movie_player');
          const v = document.querySelector('video.html5-main-video') || document.querySelector('video');
          if (!v || v.ended) return;
          const youThereBtn = document.querySelector(
            'ytmusic-you-there-renderer button, ytmusic-you-there-renderer #button, yt-confirm-dialog-renderer #confirm-button button'
          );
          if (youThereBtn && youThereBtn.offsetParent !== null) {
            try { youThereBtn.click(); } catch {}
          }
          if (p && p.unMute && !${this.desiredMuted}) p.unMute();
          if (p && p.setVolume) p.setVolume(${this.desiredVolume});
          if (p && p.playVideo) p.playVideo();
          v.muted = ${this.desiredMuted};
          v.volume = ${this.desiredVolume} / 100;
          if (v.__vanishEqGraph && v.__vanishEqGraph.ctx && v.__vanishEqGraph.ctx.state === 'suspended') {
            v.__vanishEqGraph.ctx.resume().catch(() => {});
          }
          v.play().catch(() => {});
        })();
      `);
    } catch {
      // ignore
    }
  }

  /** Loudness normalization on/off; applied by the next telemetry tick. */
  setNormalizeLoudness(on: boolean) {
    this.normalizeLoudness = Boolean(on);
  }

  private async pollPage(): Promise<any> {
    const args = `${this.desiredPlaying}, ${this.desiredMuted}, ${this.desiredVolume}, ${this.normalizeLoudness}`;
    const snap = await this.execSafe(
      `typeof window.__vanishPoll === 'function' ? window.__vanishPoll(${args}) : '__install__'`
    );
    if (snap !== "__install__") return snap;
    // First tick after a navigation: install the probe, then call it
    await this.execSafe(POLL_FN_SOURCE);
    return this.execSafe(
      `typeof window.__vanishPoll === 'function' ? window.__vanishPoll(${args}) : null`
    );
  }

  private startTelemetryLoop() {
    if (this.pollTimer) clearTimeout(this.pollTimer);

    const step = async () => {
      if (this.isQuitting) return;
      if (this.engineWin && !this.engineWin.isDestroyed()) {
        const url = this.engineWin.webContents.getURL();
        if (url.includes("music.youtube.com/watch")) {
          try {
            const snap = await this.pollPage();

            if (snap) {
              if (Array.isArray(snap.mediaActions)) {
                for (const a of snap.mediaActions) this.onMediaAction?.(String(a));
              }
              if (!snap.hasEq && snap.isPlaying) {
                void this.applyEqualizerToPage();
              }
              if (snap.adSkipped || snap.adsHit > 0) {
                for (let k = 0; k < (snap.adsHit || 1); k++) this.onAdBlocked();
              }

              const expectedVid = this.pendingTrack?.videoId || "";
              const isExpectedPlaying = Boolean(expectedVid) && snap.videoId === expectedVid && !snap.adSkipped;
              if (isExpectedPlaying) {
                this.confirmedVideoId = expectedVid;
              }

              // Enforce explicit user pause if YTM SPA ever tries to resume behind our back!
              if (!this.desiredPlaying && !snap.paused && Date.now() - this.lastUserToggleAt > 350) {
                void this.pause();
              }

              // Self-healing watchdog: if user wants music playing (desiredPlaying === true),
              // track hasn't ended, and YTM paused <video> unexpectedly (inactivity popup, ad-skip, MSE hiccup, loadVideoById cue),
              // automatically resume playback instead of silently stopping!
              const switchingNow = Date.now() - this.lastTrackSwitchAt < 2500;
              if (
                this.desiredPlaying &&
                !snap.ended &&
                !snap.adSkipped &&
                snap.paused &&
                (!expectedVid || snap.videoId === expectedVid)
              ) {
                this.unexpectedPauseTicks += 1;
                if (this.unexpectedPauseTicks >= 2) {
                  this.unexpectedPauseTicks = 0;
                  void this.resumeUnexpectedPause();
                }
              } else if (!snap.paused) {
                this.unexpectedPauseTicks = 0;
              }

              const justToggled = Date.now() - this.lastUserToggleAt < 1100;
              const justSeeked = Date.now() - this.lastSeekAt < 1300;
              const reportedTime =
                justSeeked && Math.abs(snap.currentTime - this.lastSeekTarget) > 3
                  ? this.lastSeekTarget
                  : snap.currentTime;

              const effectiveBuffering =
                snap.isBuffering || (this.desiredPlaying && !snap.ended && snap.paused && switchingNow);
              const effectivePlaying = justToggled
                ? this.desiredPlaying
                : this.desiredPlaying
                  ? snap.isPlaying || (!snap.ended && snap.paused && this.unexpectedPauseTicks < 3)
                  : false;

              const t = reportedTime * 4.4 + Date.now() * 0.0024;
              const spectrum = snap.liveSpectrum
                ? snap.liveSpectrum
                : effectivePlaying
                  ? [0, 1, 2, 3, 4].map((i) => {
                      const wave =
                        0.46 +
                        0.28 * Math.sin(t * (1.08 + i * 0.34) + i * 1.35) +
                        0.18 * Math.cos(t * (1.8 - i * 0.22) + i * 0.65);
                      return Math.max(0.16, Math.min(0.98, Number(wave.toFixed(3))));
                    })
                  : [0.14, 0.18, 0.15, 0.2, 0.14];

              this.onTelemetry({
                currentTime: reportedTime,
                duration: snap.duration,
                isPlaying: effectivePlaying,
                isBuffering: effectiveBuffering,
                volume: this.desiredVolume,
                muted: this.desiredMuted,
                spectrum,
                ended: snap.ended,
                adSkipped: snap.adSkipped,
              });

              // Only report track end when the EXPECTED track actually loaded first (never on stale old-track end events!)
              const trackMatched = Boolean(expectedVid) && this.confirmedVideoId === expectedVid;
              const endedForExpected = trackMatched && snap.ended && snap.videoId === expectedVid;
              const rogueAutoplay =
                trackMatched &&
                this.desiredPlaying &&
                Boolean(snap.videoId) &&
                snap.videoId !== expectedVid &&
                !snap.adSkipped &&
                Date.now() - this.lastTrackSwitchAt > 2500;

              const endKey = `${expectedVid || snap.videoId}_${this.lastTrackSwitchAt}`;
              if ((endedForExpected || rogueAutoplay) && this.lastEndedKey !== endKey) {
                this.lastEndedKey = endKey;
                // Do NOT call async this.pause() here (it races with nextTrack -> playTrack and pauses the next track!)
                this.onEnded();
              }
            }
          } catch {
            // ignore transient frame reload
          }
        }
      }

      this.pollTimer = setTimeout(step, this.memorySaver ? 1000 : 450);
    };

    this.pollTimer = setTimeout(step, 800);
  }

  public async hasAuthCookies(): Promise<boolean> {
    const cookies = await this.ytmSession.cookies.get({ url: "https://music.youtube.com" });
    return cookies.some((c) => c.name === "SAPISID" || c.name === "__Secure-3PAPISID");
  }

  public async openGoogleLogin(route: "ytm-first" | "direct" = "ytm-first"): Promise<void> {
    if (this.authWin && !this.authWin.isDestroyed()) {
      this.authWin.close();
      this.authWin = null;
    }

    // Clear stale accounts.google.com rejection cookies if not yet signed in
    if (!(await this.hasAuthCookies())) {
      try {
        const acctCookies = await this.ytmSession.cookies.get({ domain: "accounts.google.com" });
        for (const c of acctCookies) {
          const scheme = c.secure ? "https" : "http";
          const host = c.domain?.startsWith(".")
            ? c.domain.slice(1)
            : c.domain || "accounts.google.com";
          await this.ytmSession.cookies.remove(`${scheme}://${host}${c.path || "/"}`, c.name);
        }
      } catch {
        // non-fatal
      }
    }

    this.authHandled = false;
    const win = new BrowserWindow({
      width: route === "ytm-first" ? 960 : 540,
      height: 720,
      title: "Vanish Sound — Google Sign-In",
      backgroundColor: "#0c0c10",
      autoHideMenuBar: true,
      webPreferences: {
        partition: YTM_PARTITION,
        preload: path.join(__dirname, "authPreload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        // The preload only uses webFrame + process.versions, both available in a sandboxed preload
        sandbox: true,
      },
    });

    this.authWin = win;
    win.webContents.setUserAgent(this.cleanChromeUA);

    // Route "ytm-first" opens music.youtube.com first so Google receives authentic YouTube session cookies & referrer
    const loginUrl =
      route === "ytm-first"
        ? "https://music.youtube.com/"
        : "https://accounts.google.com/ServiceLogin?ltmpl=music&service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26next%3Dhttps%253A%252F%252Fmusic.youtube.com%252F";

    const checkLoggedIn = async (currentUrl: string) => {
      if (currentUrl.startsWith("https://music.youtube.com")) {
        if (await this.hasAuthCookies()) {
          this.closeAuthAndReload();
        }
      }
    };

    win.webContents.on("did-navigate", (_ev, url) => {
      void checkLoggedIn(url);
    });
    win.webContents.on("did-navigate-in-page", (_ev, url) => {
      void checkLoggedIn(url);
    });

    const poll = setInterval(async () => {
      if (win.isDestroyed()) {
        clearInterval(poll);
        return;
      }
      const url = win.webContents.getURL();
      if (url.startsWith("https://music.youtube.com") && (await this.hasAuthCookies())) {
        clearInterval(poll);
        this.closeAuthAndReload();
      }
    }, 1000);

    win.on("closed", () => {
      clearInterval(poll);
      // Only clear the reference if it still points at THIS window: re-opening the login
      // window used to let the old window's late "closed" event null out the new one.
      if (this.authWin !== win) return; // superseded window or already handled by closeAuthAndReload
      this.authWin = null;
      if (!this.authHandled) {
        this.authHandled = true;
        this.onAuthCompleted();
      }
    });

    void win.loadURL(loginUrl, { userAgent: this.cleanChromeUA });
  }

  public reloadAfterAuth() {
    if (this.engineWin && !this.engineWin.isDestroyed()) {
      const target = this.pendingTrack
        ? `https://music.youtube.com/watch?v=${encodeURIComponent(this.pendingTrack.videoId)}`
        : "https://music.youtube.com/";
      void this.engineWin.loadURL(target, { userAgent: this.cleanChromeUA });
    }
    this.onAuthCompleted();
  }

  private closeAuthAndReload() {
    // did-navigate, did-navigate-in-page and the 1s poll can all detect login at once
    if (this.authHandled) return;
    this.authHandled = true;
    if (this.authWin && !this.authWin.isDestroyed()) {
      this.authWin.close();
      this.authWin = null;
    }
    if (this.engineWin && !this.engineWin.isDestroyed()) {
      const target = this.pendingTrack
        ? `https://music.youtube.com/watch?v=${encodeURIComponent(this.pendingTrack.videoId)}`
        : "https://music.youtube.com/";
      void this.engineWin.loadURL(target, { userAgent: this.cleanChromeUA });
    }
    this.onAuthCompleted();
  }

  public async logoutGoogle(): Promise<void> {
    await this.ytmSession.clearStorageData({
      storages: ["cookies", "localstorage", "indexdb", "serviceworkers"],
    });
    await this.seedEuConsentCookies();
    if (this.engineWin && !this.engineWin.isDestroyed()) {
      void this.engineWin.loadURL("https://music.youtube.com/", {
        userAgent: this.cleanChromeUA,
      });
    }
    this.onAuthCompleted();
  }

  // Universal session importer: supports Cookie-Editor JSON, Netscape cookies.txt,
  // Chrome/Edge Copy as PowerShell, Copy as cURL (bash & cmd), Copy as fetch, and raw Cookie header
  public async importCookiesString(rawInput: string): Promise<boolean> {
    const trimmed = rawInput.trim();
    const cleaned = trimmed.replace(/\^\r?\n/g, " ").replace(/\^"/g, '"').replace(/\^%/g, "%").trim();
    const cookiePairs: Array<{ name: string; value: string; domain?: string; httpOnly?: boolean }> = [];

    // 1. Cookie-Editor / EditThisCookie JSON array export
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cookies) ? parsed.cookies : [];
        for (const item of arr) {
          if (item && typeof item.name === "string" && typeof item.value === "string") {
            const dom = typeof item.domain === "string" ? item.domain : ".youtube.com";
            if (dom.includes("youtube.com") || dom.includes("google.com")) {
              cookiePairs.push({
                name: item.name.trim(),
                value: item.value.trim(),
                domain: dom.includes("youtube.com") ? ".youtube.com" : ".google.com",
                httpOnly: Boolean(item.httpOnly),
              });
            }
          }
        }
      } catch {
        // not JSON, fall through
      }
    }

    // 2. Netscape cookies.txt format (tab-separated lines)
    if (cookiePairs.length === 0) {
      const lines = cleaned.split(/\r?\n/);
      const netscapeLines = lines.filter((l) => !l.startsWith("#") && l.split("\t").length >= 7);
      if (netscapeLines.length > 0) {
        for (const line of netscapeLines) {
          const cols = line.split("\t");
          const domain = cols[0]?.trim();
          const name = cols[5]?.trim();
          const value = cols[6]?.trim();
          if (name && value && (domain.includes("youtube.com") || domain.includes("google.com"))) {
            cookiePairs.push({
              name,
              value,
              domain: domain.includes("youtube.com") ? ".youtube.com" : ".google.com",
            });
          }
        }
      }
    }

    // 3. Chrome / Edge "Copy as PowerShell" (System.Net.Cookie("NAME", "VALUE", ...))
    if (cookiePairs.length === 0 && /System\.Net\.Cookie\(/i.test(trimmed)) {
      const psRe = /System\.Net\.Cookie\(\s*["']([^"']+)["']\s*,\s*["']([^"']*)["']/gi;
      let m: RegExpExecArray | null;
      while ((m = psRe.exec(trimmed)) !== null) {
        if (m[1] && m[2]) {
          cookiePairs.push({ name: m[1].trim(), value: m[2].trim(), domain: ".youtube.com" });
        }
      }
    }

    // 4. cURL (-b '...' or -H 'cookie: ...'), Copy as fetch ("cookie": "..."), or raw Cookie header
    if (cookiePairs.length === 0) {
      let rawHeader = cleaned;
      const match =
        cleaned.match(/-b\s+['"]([^'"]+)['"]/i) ||
        cleaned.match(/-H\s+['"]cookie:\s*([^'"]+)['"]/i) ||
        cleaned.match(/["']cookie["']\s*:\s*["']([^"']+)["']/i) ||
        cleaned.match(/^cookie:\s*(.+)$/im);
      if (match && match[1]) {
        rawHeader = match[1];
      }

      for (const pair of rawHeader.split(";").map((s) => s.trim()).filter(Boolean)) {
        const idx = pair.indexOf("=");
        if (idx <= 0) continue;
        const name = pair.slice(0, idx).trim();
        const value = pair.slice(idx + 1).trim();
        if (name && value && !name.includes(" ")) {
          cookiePairs.push({ name, value, domain: ".youtube.com" });
        }
      }
    }

    let imported = 0;
    const expiry = Math.floor(Date.now() / 1000) + 365 * 86400;

    for (const item of cookiePairs) {
      const details: Electron.CookiesSetDetails = {
        url: item.domain?.includes("google.com")
          ? "https://accounts.google.com"
          : "https://music.youtube.com",
        name: item.name,
        value: item.value,
        path: "/",
        secure: true,
        httpOnly: Boolean(item.httpOnly),
        sameSite: "no_restriction",
        expirationDate: expiry,
      };
      // RFC 6265: __Host- cookies must not specify a domain attribute
      if (!item.name.startsWith("__Host-")) {
        details.domain = item.domain || ".youtube.com";
      }
      try {
        await this.ytmSession.cookies.set(details);
        imported += 1;
      } catch {
        // ignore invalid cookie entries
      }
    }

    if (imported > 0) {
      this.reloadAfterAuth();
    }
    return await this.hasAuthCookies();
  }

  public destroy() {
    this.isQuitting = true;
    if (this.verifyTimer) clearTimeout(this.verifyTimer);
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.authWin && !this.authWin.isDestroyed()) this.authWin.destroy();
    if (this.engineWin && !this.engineWin.isDestroyed()) this.engineWin.destroy();
  }
}
