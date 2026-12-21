import { useEffect } from "react";
import { isMobile } from "../lib/platform";
import { useAppStore } from "../store/useAppStore";

/** The layer glass and pixel themes draw on: wallpaper, drifting light, pixel grid.
 *  Hidden by CSS in the other themes. data-calm stills the motion on phones and with
 *  memory saver on. */
export function FxBackdrop() {
  const calm = useAppStore((s) => isMobile || s.settings.memorySaver);
  useEffect(() => {
    document.documentElement.toggleAttribute("data-calm", calm);
  }, [calm]);
  return (
    <div className="fx-backdrop" aria-hidden="true">
      <div className="fx-wallpaper" />
      <div className="fx-blob b1" />
      <div className="fx-blob b2" />
      <div className="fx-blob b3" />
      <div className="fx-pixels" />
    </div>
  );
}
