import { LyricLine } from "../types/music";

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function findActiveLyricIndex(lines: LyricLine[], currentTimeSec: number): number {
  if (!lines.length) return -1;
  const nowMs = currentTimeSec * 1000 + 180;
  let active = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].timeMs <= nowMs) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  if (clean.length !== 6) return [139, 92, 246];
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if ([r, g, b].some(Number.isNaN)) return [139, 92, 246];
  return [r, g, b];
}

export function formatRelativeTime(unixSec: number, lang: string): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSec);
  if (diff < 60) return lang === "en" ? "just now" : "только что";
  if (diff < 3600) {
    const m = Math.floor(diff / 60);
    return lang === "en" ? `${m}m ago` : `${m} мин назад`;
  }
  if (diff < 86400) {
    const h = Math.floor(diff / 3600);
    return lang === "en" ? `${h}h ago` : `${h} ч назад`;
  }
  const d = Math.floor(diff / 86400);
  return lang === "en" ? `${d}d ago` : `${d} дн назад`;
}
