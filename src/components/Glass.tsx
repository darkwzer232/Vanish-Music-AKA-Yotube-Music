// What the Liquid Glass theme needs besides CSS: lenses for its floating panes, the light taken
// from the cover, and the point under the finger where a pressed button lights up.
import { useEffect, useState } from "react";
import { createLens } from "../lib/lens";
import { isGlass } from "../lib/themes";
import { useAppStore } from "../store/useAppStore";

/** Gives a pane its bent rim (--lens). Off in other themes and while a game runs. */
export function useLens<T extends HTMLElement>(edge = 18, depth = 26) {
  const [el, setEl] = useState<T | null>(null);
  const on = useAppStore((s) => isGlass(s.settings) && !s.gaming);
  useEffect(() => {
    if (!el || !on) return;
    const lens = createLens(edge, depth);
    const fit = () => lens.fit(el.offsetWidth, el.offsetHeight, parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0);
    const size = new ResizeObserver(fit);
    size.observe(el);
    el.style.setProperty("--lens", `url(#${lens.id})`);
    return () => {
      size.disconnect();
      el.style.removeProperty("--lens");
      lens.remove();
    };
  }, [el, on, edge, depth]);
  return setEl;
}

const W = 96;
const H = 60;
/** White text stays readable on the brightest spot. */
const BRIGHTEST = 0.21;

/** The cover as soft light: tiny and already blurred, so stretching it over the window costs
 *  nothing while it stands there. null when the picture may not be read. */
async function coverLight(url: string): Promise<string | null> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = url;
  try {
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    // Wider than the canvas: the blur must not pull darkness in from its edges.
    ctx.filter = "blur(10px) saturate(1.15)";
    const side = W * 1.7;
    ctx.drawImage(img, (W - side) / 2, (H - side) / 2, side, side);
    const px = ctx.getImageData(0, 0, W, H);
    let top = 0;
    for (let i = 0; i < px.data.length; i += 4) {
      top = Math.max(top, (0.2126 * px.data[i] + 0.7152 * px.data[i + 1] + 0.0722 * px.data[i + 2]) / 255);
    }
    const k = Math.min(1.1, BRIGHTEST / Math.max(0.05, top));
    for (let i = 0; i < px.data.length; i++) if (i % 4 !== 3) px.data[i] *= k;
    ctx.putImageData(px, 0, 0);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

/** The light behind the glass; also in --cover-light for the phone's full player. */
export function CoverLight() {
  const glass = useAppStore((s) => isGlass(s.settings));
  // An own style keeps the background its owner chose.
  const on = useAppStore((s) => s.settings.theme === "liquid-glass");
  const url = useAppStore((s) => s.playback.track?.thumbnail ?? null);
  const [lights, setLights] = useState<{ id: number; src: string }[]>([]);

  useEffect(() => {
    const root = document.documentElement.style;
    const dark = () => {
      root.removeProperty("--cover-light");
      setLights([]);
    };
    if (!on || !url) return dark();
    let gone = false;
    void coverLight(url).then((src) => {
      if (gone) return;
      // A cover that cannot be read must not leave the last song's light behind.
      if (!src) return dark();
      root.setProperty("--cover-light", `url(${src})`);
      // The new one fades in over the last one.
      setLights((was) => [...was.slice(-1), { id: (was.at(-1)?.id ?? 0) + 1, src }]);
    });
    return () => {
      gone = true;
    };
  }, [on, url]);

  useEffect(() => () => void document.documentElement.style.removeProperty("--cover-light"), []);

  useEffect(() => {
    if (!glass) return;
    const down = (e: PointerEvent) => {
      const el = (e.target as Element | null)?.closest?.<HTMLElement>("button, .switch, .m-switch");
      if (!el) return;
      const box = el.getBoundingClientRect();
      el.style.setProperty("--px", `${e.clientX - box.left}px`);
      el.style.setProperty("--py", `${e.clientY - box.top}px`);
    };
    window.addEventListener("pointerdown", down, { capture: true, passive: true });
    return () => window.removeEventListener("pointerdown", down, { capture: true });
  }, [glass]);

  if (!on) return null;
  return (
    <>
      {lights.map((l) => (
        <div key={l.id} className="fx-cover" style={{ backgroundImage: `url(${l.src})` }} />
      ))}
    </>
  );
}
