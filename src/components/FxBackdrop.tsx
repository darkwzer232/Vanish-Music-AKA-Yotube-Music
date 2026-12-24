import { useEffect } from "react";
import { isMobile } from "../lib/platform";
import { motionMode, onSystemMotionChange } from "../lib/motion";
import { useAppStore } from "../store/useAppStore";
import { CoverLight } from "./Glass";

/** The layer the glass theme and own styles draw on: wallpaper and the cover's light.
 *  Hidden by CSS in the other themes. data-calm (phones, memory saver) lightens the blur. */
export function FxBackdrop() {
  const calm = useAppStore((s) => isMobile || s.settings.memorySaver || s.gaming);
  useEffect(() => {
    document.documentElement.toggleAttribute("data-calm", calm);
  }, [calm]);
  // No glass at all while a game needs the graphics card.
  const plain = useAppStore((s) => s.gaming);
  useEffect(() => {
    document.documentElement.toggleAttribute("data-plain", !!plain);
  }, [plain]);
  // One mark for every stylesheet: no movement wanted.
  const motion = useAppStore((s) => (s.gaming ? "off" : s.settings.motion));
  useEffect(() => {
    const mark = () => document.documentElement.toggleAttribute("data-still", motionMode(motion) === "off");
    mark();
    return onSystemMotionChange(mark);
  }, [motion]);
  return (
    <div className="fx-backdrop" aria-hidden="true">
      <div className="fx-light" />
      <CoverLight />
      <div className="fx-wallpaper" />
    </div>
  );
}
