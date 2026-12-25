/** The embed is the only remote frame. Never load a third-party script in the
 * privileged Tauri document. Keep YouTube's postMessage transport in one place. */
export const YOUTUBE = "https://www.youtube.com";
export type View = {
  session: number;
  revision: number;
  seekId: number;
  videoId: string;
  active: boolean;
  play: boolean;
  position: number;
  volume: number;
  muted: boolean;
  rate: number;
};

export function embedUrl(view: View, origin: string) {
  if (!/^[\w-]{11}$/.test(view.videoId)) throw new Error("Invalid video ID");
  const url = new URL("/embed/" + view.videoId, YOUTUBE);
  url.search = new URLSearchParams({
    enablejsapi: "1", controls: "1", playsinline: "1", autoplay: "0", origin,
    start: String(Math.max(0, Math.floor(view.position))),
  }).toString();
  return url.href;
}

export type Status = "playing" | "paused" | "ended" | "buffering" | "progress" | "closed";

export function playerMessage(e: Pick<MessageEvent, "origin" | "source" | "data">, frame: Window | null) {
  if (!frame || e.source !== frame || e.origin !== YOUTUBE || typeof e.data !== "string" || e.data.length > 512000) return null;
  try {
    const data = JSON.parse(e.data);
    if (!data || typeof data.event !== "string") return null;
    return data as { event: string; info?: unknown };
  } catch {
    return null;
  }
}

export function asStatus(code: unknown): Status | null {
  switch (code) {
    case 0: return "ended";
    case 1: return "playing";
    case 2: return "paused";
    case 3: return "buffering";
    default: return null;
  }
}

export function measure(n: unknown) {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
}

type Send = (method: string, ...args: (string | boolean | number)[]) => void;

// Only change transport when asked. Dragging a volume slider must not resume a
// video that the user paused using YouTube's own controls.
export function applyView(next: View, prev: View | null, send: Send) {
  if (!prev || next.volume !== prev.volume || next.muted !== prev.muted) {
    if (next.muted || next.volume === 0) send("mute");
    send("setVolume", next.volume);
    if (!next.muted && next.volume > 0) send("unMute");
  }
  if (!prev || next.rate !== prev.rate) send("setPlaybackRate", next.rate);
  if (prev && next.seekId !== prev.seekId) send("seekTo", next.position, true);
  if (!prev || next.play !== prev.play || (prev.seekId !== next.seekId && !next.play)) {
    send(next.play ? "playVideo" : "pauseVideo");
  }
}
