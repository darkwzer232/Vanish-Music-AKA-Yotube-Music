// Must be the first import of the UI entry: it sets window.vanish before bridge.ts loads.
import { createTauriVanish, installWindowDrag, isTauri } from "./lib/tauriVanish";

if (isTauri() && !window.vanish) {
  window.vanish = createTauriVanish();
  // Only the main window is dragged; the Dynamic Island stays where settings put it.
  if (location.pathname.endsWith("island.html") === false) installWindowDrag();
}
