import { useEffect } from "react";
import { isMobile } from "../lib/platform";
import { useAppStore } from "../store/useAppStore";

/** The layer the glass theme and own styles draw on: wallpaper and a still light.
 *  Hidden by CSS in the other themes. data-calm (phones, memory saver) lightens the blur. */
export function FxBackdrop() {
  const calm = useAppStore((s) => isMobile || s.settings.memorySaver);
  useEffect(() => {
    document.documentElement.toggleAttribute("data-calm", calm);
  }, [calm]);
  return (
    <div className="fx-backdrop" aria-hidden="true">
      <div className="fx-wallpaper" />
      <div className="fx-light" />
    </div>
  );
}
