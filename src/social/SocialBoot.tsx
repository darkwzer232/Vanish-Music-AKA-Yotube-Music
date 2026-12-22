import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../lib/tauriVanish";
import { useSocial } from "./social";
import { Alerts } from "./AlertCards";
import { runAction } from "./actions";
import { useAppStore } from "../store/useAppStore";
import "../styles/social.css";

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
    const act = listen<{ action: string; who: string }>("social-action", ({ payload }) => void runAction(payload.action, payload.who));
    // The chat left open counts as read again once the user is back at it.
    const back = () => {
      const st = useSocial.getState();
      if (st.openChat && useAppStore.getState().activeTab === "friends") st.setOpenChat(st.openChat);
    };
    window.addEventListener("focus", back);
    return () => {
      window.removeEventListener("focus", back);
      for (const l of [off, act]) void l.then((f) => f());
    };
  }, []);
  return <Alerts />;
}
