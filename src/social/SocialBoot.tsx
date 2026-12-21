import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../lib/tauriVanish";
import { useSocial } from "./social";

/** Connects the social client at start and whenever the sync sign-in changes, so messages
 *  and invitations arrive on any tab. */
export function SocialBoot() {
  useEffect(() => {
    if (!isTauri()) return;
    void useSocial.getState().start();
    const off = listen<{ signedIn: boolean }>("sync-status", ({ payload }) => {
      const st = useSocial.getState();
      if (payload.signedIn && (st.status === "signed-out" || st.status === "off")) void st.start();
      if (!payload.signedIn && st.status !== "signed-out" && st.status !== "off") {
        st.stop();
        useSocial.setState({ status: "signed-out" });
      }
    });
    return () => void off.then((f) => f());
  }, []);
  return null;
}
