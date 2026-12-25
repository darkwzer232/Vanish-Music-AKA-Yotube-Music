import { useEffect, useRef, type RefObject } from "react";

/** Auto-scroll waits this long after the user scrolls the lyrics by hand. */
const USER_SCROLL_PAUSE_MS = 3000;

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let n = el.parentElement; n; n = n.parentElement) {
    const { overflowY } = getComputedStyle(n);
    if ((overflowY === "auto" || overflowY === "scroll") && n.scrollHeight > n.clientHeight) return n;
  }
  return null;
}

/**
 * Keep the active lyric line centred by scrolling only its own scroll container.
 * scrollIntoView() also scrolled every ancestor (the whole page jumped on phones) and fought
 * the user's own scrolling; here a touch / wheel on the container pauses it for 3 s.
 */
export function useLyricAutoScroll(
  activeRef: RefObject<HTMLElement | null>,
  activeIndex: number,
  enabled = true
) {
  const pausedUntil = useRef(0);
  const container = useRef<HTMLElement | null>(null);
  const detach = useRef<(() => void) | null>(null);

  useEffect(() => () => detach.current?.(), []);

  useEffect(() => {
    const el = activeRef.current;
    if (!enabled || !el) return;
    const box = scrollParent(el);
    if (!box) return;
    if (container.current !== box) {
      detach.current?.();
      const pause = () => {
        pausedUntil.current = Date.now() + USER_SCROLL_PAUSE_MS;
      };
      box.addEventListener("wheel", pause, { passive: true });
      box.addEventListener("touchstart", pause, { passive: true });
      box.addEventListener("touchmove", pause, { passive: true });
      container.current = box;
      detach.current = () => {
        box.removeEventListener("wheel", pause);
        box.removeEventListener("touchstart", pause);
        box.removeEventListener("touchmove", pause);
      };
    }
    if (Date.now() < pausedUntil.current) return;
    const offset = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    box.scrollTo({
      top: offset - box.clientHeight / 2 + el.clientHeight / 2,
      behavior: "smooth",
    });
  }, [activeRef, activeIndex, enabled]);
}
