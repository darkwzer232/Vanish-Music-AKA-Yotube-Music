// Built-in themes and the user's own style ("custom"): a base world plus colours, corners,
// glass strength and an optional wallpaper. A style travels as a short code (VS1:…) so it
// can be pasted into a friend's app.
import type { AppSettings } from "../types/music";

export type BaseTheme = "obsidian-glass" | "midnight-black" | "emerald-classic" | "alabaster-light" | "liquid-glass" | "material" | "hi-fi";

export interface CustomTheme {
  base: BaseTheme;
  bg: string;
  surface: string;
  text: string;
  /** 0–40 px; only the glass base blurs. */
  blur: number;
  corners: "round" | "soft" | "square";
  /** https image shown behind everything, or "". */
  wallpaper: string;
  /** 0–1 darkening over the wallpaper, so text stays readable. */
  dim: number;
}

export const THEMES: { id: BaseTheme | "custom"; name: string; preview: string }[] = [
  { id: "obsidian-glass", name: "Graphite", preview: "linear-gradient(135deg, #0d0c0b, #221c17 60%, #ff8a4c)" },
  { id: "liquid-glass", name: "Liquid Glass", preview: "linear-gradient(180deg, transparent 46%, rgba(255,255,255,.55) 47% 49%, rgba(255,255,255,.2) 50%), linear-gradient(120deg, #2f6bd8, #7a4bd0 45%, #e8636f)" },
  {
    id: "hi-fi",
    name: "Hi-Fi",
    preview:
      "linear-gradient(90deg, #ced1d2 0 26%, transparent 26%), " +
      [30, 55, 85, 60, 95, 70, 40, 62, 28]
        .map((h, i) => `linear-gradient(#ff8a4c, #ff8a4c) ${38 + i * 6.6}% 100% / 5px ${h * 0.8}% no-repeat`)
        .join(", ") +
      ", #0c0d0e",
  },
  { id: "material", name: "Material You", preview: "linear-gradient(135deg, #1d2024 0 40%, #3b4a63 40% 70%, #d6e3ff 70%)" },
  { id: "midnight-black", name: "OLED Black", preview: "linear-gradient(135deg, #000, #121216, #000)" },
  { id: "emerald-classic", name: "Emerald", preview: "linear-gradient(135deg, #070f0b, #122a1f, #34d399)" },
  { id: "alabaster-light", name: "Alabaster", preview: "linear-gradient(135deg, #f3f4f8, #fff, #e2e8f0)" },
];

export const DEFAULT_CUSTOM: CustomTheme = {
  base: "liquid-glass",
  bg: "#0a0c14",
  surface: "#ffffff",
  text: "#f4f6fb",
  blur: 8,
  corners: "round",
  wallpaper: "",
  dim: 0.35,
};

const HEX = /^#[0-9a-f]{6}$/i;
const BASES: BaseTheme[] = ["obsidian-glass", "midnight-black", "emerald-classic", "alabaster-light", "liquid-glass", "material", "hi-fi"];
/** Ids from earlier versions. */
const RENAMED: Record<string, BaseTheme> = { pixel: "material" };

/** Liquid Glass itself, or the user's own style built on it. */
export function isGlass(settings: Pick<AppSettings, "theme" | "customTheme">): boolean {
  return settings.theme === "liquid-glass" || (settings.theme === "custom" && cleanCustom(settings.customTheme).base === "liquid-glass");
}

/** A style from settings or a pasted code, with every field checked and clamped. */
export function cleanCustom(raw: unknown): CustomTheme {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof CustomTheme, unknown>>;
  const hex = (v: unknown, d: string) => (typeof v === "string" && HEX.test(v) ? v.toLowerCase() : d);
  const num = (v: unknown, d: number, lo: number, hi: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
  const wallpaper = typeof r.wallpaper === "string" && /^https:\/\/[^\s"'()\\]+$/i.test(r.wallpaper) ? r.wallpaper.slice(0, 500) : "";
  return {
    base: BASES.includes(r.base as BaseTheme)
      ? (r.base as BaseTheme)
      : (RENAMED[String(r.base)] ?? DEFAULT_CUSTOM.base),
    bg: hex(r.bg, DEFAULT_CUSTOM.bg),
    surface: hex(r.surface, DEFAULT_CUSTOM.surface),
    text: hex(r.text, DEFAULT_CUSTOM.text),
    blur: num(r.blur, DEFAULT_CUSTOM.blur, 0, 40),
    corners: r.corners === "soft" || r.corners === "square" ? r.corners : "round",
    wallpaper,
    dim: num(r.dim, DEFAULT_CUSTOM.dim, 0, 0.9),
  };
}

export function encodeStyle(t: CustomTheme): string {
  const json = JSON.stringify(t);
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(json)));
  return `VS1:${b64}`;
}

export function decodeStyle(code: string): CustomTheme | null {
  const m = code.trim().match(/^VS1:([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  try {
    const bytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    return cleanCustom(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const rgba = (hex: string, a: number) => `rgba(${rgb(hex).join(", ")}, ${a})`;
/** Relative luminance, for picking the play button and light/dark details. */
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const CUSTOM_VARS = [
  "--bg-base",
  "--bg-rail",
  "--bg-chrome",
  "--bg-elevated",
  "--bg-hover",
  "--bg-popover",
  "--hairline",
  "--hairline-strong",
  "--text-primary",
  "--text-secondary",
  "--text-muted",
  "--play-bg",
  "--play-fg",
  "--glass-blur",
  "--wallpaper",
  "--wallpaper-dim",
];

/** CSS variables for a custom style, derived from its three colours. */
export function customVars(t: CustomTheme): Record<string, string> {
  const light = luminance(t.bg) > 0.5;
  return {
    "--bg-base": t.bg,
    "--bg-rail": rgba(t.bg, 0.82),
    "--bg-chrome": rgba(t.bg, 0.76),
    "--bg-elevated": rgba(t.surface, light ? 0.06 : 0.06),
    "--bg-hover": rgba(t.surface, light ? 0.1 : 0.11),
    "--bg-popover": rgba(t.bg, 0.94),
    "--hairline": rgba(t.text, 0.09),
    "--hairline-strong": rgba(t.text, 0.18),
    "--text-primary": t.text,
    "--text-secondary": rgba(t.text, 0.72),
    "--text-muted": rgba(t.text, 0.56),
    "--play-bg": t.text,
    "--play-fg": t.bg,
    "--glass-blur": `${t.blur}px`,
    "--wallpaper": t.wallpaper ? `url("${t.wallpaper}")` : "none",
    "--wallpaper-dim": String(t.dim),
  };
}

/** Whether the frame around the content is light: Alabaster, Hi-Fi's metal, a light custom style. */
export function isLightFrame(settings: Pick<AppSettings, "theme" | "customTheme">): boolean {
  if (settings.theme !== "custom") return settings.theme === "alabaster-light" || settings.theme === "hi-fi";
  const t = cleanCustom(settings.customTheme);
  return t.base === "hi-fi" || luminance(t.bg) > 0.5;
}

/** Sets data-theme (and, for a custom style, its variables) on <html>. */
export function applyThemeAttrs(settings: AppSettings) {
  const root = document.documentElement;
  for (const v of CUSTOM_VARS) root.style.removeProperty(v);
  if (settings.theme === "custom") {
    const t = cleanCustom(settings.customTheme);
    root.setAttribute("data-theme", t.base);
    root.setAttribute("data-custom", "");
    root.setAttribute("data-corners", t.corners);
    root.toggleAttribute("data-light", luminance(t.bg) > 0.5);
    for (const [k, v] of Object.entries(customVars(t))) root.style.setProperty(k, v);
  } else {
    root.setAttribute("data-theme", RENAMED[settings.theme] ?? settings.theme);
    root.removeAttribute("data-custom");
    root.removeAttribute("data-light");
    root.setAttribute("data-corners", "round");
  }
}

/** Runs a theme change as a circular reveal from (x, y) where the browser can; instantly otherwise. */
export function withThemeReveal(x: number, y: number, change: () => Promise<unknown> | void) {
  const doc = document as Document & { startViewTransition?: (cb: () => Promise<unknown> | void) => { ready: Promise<void> } };
  const reduced = document.documentElement.hasAttribute("data-still");
  if (!doc.startViewTransition || reduced) {
    void change();
    return;
  }
  const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const vt = doc.startViewTransition(change);
  void vt.ready.then(() => {
    document.documentElement.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 520, easing: "cubic-bezier(0.16, 1, 0.3, 1)", pseudoElement: "::view-transition-new(root)" },
    );
  });
}

/** The user's own font, or null for the theme's. Older versions stored "Golos Text" for "never
 *  touched", so that name means the theme's font and a deliberate Golos is "Golos". */
export function fontFace(name: string): string | null {
  switch (name) {
    case "Golos":
      return '"Golos Text Variable", "Segoe UI", system-ui, sans-serif';
    case "Roboto Flex":
      return '"Roboto Flex Variable", "Golos Text Variable", system-ui, sans-serif';
    case "JetBrains Mono":
      return '"JetBrains Mono Variable", ui-monospace, monospace';
    case "system":
      return '"Segoe UI", system-ui, sans-serif';
    default:
      return null;
  }
}
