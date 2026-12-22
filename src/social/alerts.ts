/**
 * What tells the user about friends: a card at the top while the app is in front, a system
 * notification (src-tauri/src/notify.rs) while it is not. Also the "update is ready" card.
 */
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";

export interface Alert {
  /** One card per id: a newer one replaces it. */
  id: string;
  kind: "message" | "request" | "info" | "update";
  /** The friend's user id; empty for updates. */
  who: string;
  title: string;
  body: string;
}

const SHOW_MS: Record<Alert["kind"], number | null> = { message: 6000, info: 6000, request: 20_000, update: null };

interface AlertState {
  alerts: Alert[];
  show: (a: Alert) => void;
  close: (id: string) => void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useAlerts = create<AlertState>((set, get) => ({
  alerts: [],
  show: (a) => {
    clearTimeout(timers.get(a.id));
    set((s) => ({ alerts: [...s.alerts.filter((x) => x.id !== a.id), a].slice(-3) }));
    const ms = SHOW_MS[a.kind];
    if (ms) timers.set(a.id, setTimeout(() => get().close(a.id), ms));
  },
  close: (id) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    set((s) => ({ alerts: s.alerts.filter((x) => x.id !== id) }));
  },
}));

export const inFront = () => document.visibilityState === "visible" && document.hasFocus();

/** Shows it where the user is looking. */
export function notify(a: Alert) {
  if (inFront()) {
    useAlerts.getState().show(a);
    return;
  }
  const request = a.kind === "request";
  void invoke("social_notify", {
    notice: {
      who: a.who,
      title: a.title,
      body: a.body,
      accept: request ? "Принять" : null,
      decline: request ? "Отклонить" : null,
    },
  }).catch(() => useAlerts.getState().show(a));
}
