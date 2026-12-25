// Must be the first import of the UI entry: it sets window.vanish before bridge.ts loads.
import { createTauriVanish, installWindowDrag, isTauri } from "./lib/tauriVanish";
import { isMobile } from "./lib/platform";

if (isTauri() && !window.vanish) {
  window.vanish = createTauriVanish();
  // Only the desktop main window is dragged; the Dynamic Island stays where settings put it,
  // and on a phone there is no window to drag (the handler would only cost touch latency).
  if (!isMobile && location.pathname.endsWith("island.html") === false) installWindowDrag();
}
