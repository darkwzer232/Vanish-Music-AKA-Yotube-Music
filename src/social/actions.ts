import { useAppStore } from "../store/useAppStore";
import { useAlerts } from "./alerts";
import { useSocial } from "./social";

/** Friends are loaded a moment after start; a tapped notification can be what started the app. */
async function ready(): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    if (useSocial.getState().status === "ready") return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/** A button or a tap on a card or a system notification. */
export async function runAction(action: string, who: string) {
  const { close } = useAlerts.getState();
  if (!(await ready())) return;
  const st = useSocial.getState();
  const link = st.friendships.find((f) => f.requester === who || f.addressee === who);
  const toast = useAppStore.getState().pushToast;
  try {
    if (action === "accept" && link && !link.accepted && link.requester === who) {
      await st.accept(who);
      toast(`${st.profiles[who]?.name || "Друг"} теперь у вас в друзьях`, "accent");
    } else if (action === "decline" && link && !link.accepted && link.requester === who) {
      await st.removeFriend(who);
      toast("Заявка отклонена");
    } else if (action === "open") {
      useAppStore.getState().setTab("friends");
      if (link?.accepted) st.setOpenChat(who);
    }
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), "error");
    return;
  }
  for (const id of [`request:${who}`, ...(action === "open" ? [`message:${who}`, `info:${who}`] : [])]) close(id);
}
