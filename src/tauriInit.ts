// Must be the first import of the UI entry: it sets window.vanish before bridge.ts loads.
import { createTauriVanish, installWindowDrag, isTauri } from "./lib/tauriVanish";

if (isTauri() && !window.vanish) {
  window.vanish = createTauriVanish();
  installWindowDrag();
}
