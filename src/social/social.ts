// Friends, chat and "listen together" on the sync Supabase project (supabase/social.sql).
//
// The page never holds a refresh token: the Rust side signs in (sync) and hands out short
// access tokens through social_token. Row changes (messages, requests, what friends play)
// arrive through Realtime postgres_changes, filtered by RLS. A listen-together room is a
// private broadcast channel room:<code>; the host sends the playback state, guests follow.
import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { isTauri } from "../lib/tauriVanish";
import { useAppStore } from "../store/useAppStore";
import { useProgressStore } from "../store/useProgressStore";
import type { Track } from "../types/music";

interface Session {
  url: string;
  key: string;
  userId: string;
  email: string;
}

export interface NowPlaying {
  id: string;
  title: string;
  artist: string;
  thumbnail: string;
  playing: boolean;
  room?: string | null;
}

export interface Profile {
  id: string;
  name: string;
  friend_code: string;
  now_playing: NowPlaying | null;
  seen_at: string;
}

export interface Friendship {
  requester: string;
  addressee: string;
  accepted: boolean;
}

export interface Message {
  id: number;
  sender: string;
  recipient: string;
  body: string;
  track: Track | null;
  room: string | null;
  created_at: string;
}

export interface RoomMember {
  id: string;
  name: string;
  host: boolean;
}

interface RoomState {
  code: string;
  host: boolean;
  members: RoomMember[];
}

/** What the host broadcasts: enough for a guest to land on the same second. */
interface PlayState {
  track: Track | null;
  positionSec: number;
  playing: boolean;
  sentAt: number;
}

type Status = "off" | "signed-out" | "loading" | "ready" | "no-schema" | "error";

interface SocialState {
  status: Status;
  error: string | null;
  me: Profile | null;
  profiles: Record<string, Profile>;
  friendships: Friendship[];
  messages: Message[];
  unread: Record<string, number>;
  openChat: string | null;
  room: RoomState | null;

  start: () => Promise<void>;
  stop: () => void;
  setName: (name: string) => Promise<void>;
  addFriend: (code: string) => Promise<void>;
  accept: (otherId: string) => Promise<void>;
  removeFriend: (otherId: string) => Promise<void>;
  setOpenChat: (id: string | null) => void;
  send: (to: string, body: string, extra?: { track?: Track; room?: string }) => Promise<void>;
  createRoom: () => Promise<string>;
  joinRoom: (code: string) => Promise<void>;
  leaveRoom: () => Promise<void>;
}

const ROOM_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const ROOM_CODE = /^[0-9A-Z]{10}$/;

export function newRoomCode(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ROOM_ALPHABET[b % 32]).join("");
}

/** Room codes are typed by hand: drop spaces and dashes, read O as 0 and I/L as 1. */
export function normalizeRoomCode(typed: string): string | null {
  const code = typed
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  return ROOM_CODE.test(code) ? code : null;
}

/** Seconds a guest may drift from the host before it seeks. */
export const DRIFT_SEC = 2.5;

/** Where a guest should be, given the host's state and when it was sent. */
export function targetPosition(state: PlayState, now: number): number {
  if (!state.playing) return state.positionSec;
  return state.positionSec + Math.max(0, now - state.sentAt) / 1000;
}

let client: SupabaseClient | null = null;
let session: Session | null = null;
let rowsChannel: RealtimeChannel | null = null;
let roomChannel: RealtimeChannel | null = null;
let stopHostSync: (() => void) | null = null;
let stopPresence: (() => void) | null = null;

const friendlyError = (e: unknown): string => {
  const msg = e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e);
  if (/relation .* does not exist|Could not find the (table|function)|PGRST20[25]/i.test(msg)) {
    return "В проекте Supabase нет таблиц для друзей — выполните supabase/social.sql";
  }
  if (/no user with this code/i.test(msg)) return "Нет пользователя с таким кодом";
  if (/own code/i.test(msg)) return "Это ваш собственный код";
  if (/row-level security/i.test(msg)) return "Можно писать только друзьям";
  return msg;
};

function snapshot(): PlayState {
  const app = useAppStore.getState();
  const progress = useProgressStore.getState();
  return {
    track: app.playback.track ?? null,
    positionSec: progress.currentTime,
    playing: progress.isPlaying,
    sentAt: Date.now(),
  };
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const ART_HOST = /^https:\/\/([a-z0-9-]+\.)*(ytimg\.com|googleusercontent\.com|ggpht\.com|sndcdn\.com)\//i;

/** A track that came from another user (chat, room): only the fields we use, bounded, and a
 *  cover only from the music CDNs, so a crafted message cannot make us load a tracker image
 *  (which would show the sender our IP address) or play something that is not a video id. */
export function safeTrack(raw: unknown): Track | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const id = text(r.id, 11);
  if (!VIDEO_ID.test(id)) return null;
  const thumb = text(r.thumbnail, 1000);
  const dur = Number(r.durationSec);
  return {
    id,
    title: text(r.title, 300),
    artist: text(r.artist, 300),
    album: text(r.album, 300) || null,
    durationSec: Number.isFinite(dur) && dur >= 0 && dur < 86_400 ? dur : 0,
    thumbnail: ART_HOST.test(thumb) ? thumb : "",
  };
}

async function applyHostState(state: PlayState) {
  const app = useAppStore.getState();
  const local = useProgressStore.getState();
  const track = safeTrack(state.track);
  if (!track) return;
  state = { ...state, track };
  const want = targetPosition(state, Date.now());
  if (app.playback.track?.id !== track.id) {
    await app.playTrack(track, [track], want);
    if (!state.playing) await useAppStore.getState().togglePlay();
    return;
  }
  if (Math.abs(local.currentTime - want) > DRIFT_SEC) await app.seekTo(want);
  if (local.isPlaying !== state.playing) await app.togglePlay();
}

export const useSocial = create<SocialState>((set, get) => ({
  status: "off",
  error: null,
  me: null,
  profiles: {},
  friendships: [],
  messages: [],
  unread: {},
  openChat: null,
  room: null,

  start: async () => {
    if (!isTauri()) {
      set({ status: "off" });
      return;
    }
    let s: Session | null;
    try {
      s = await invoke<Session | null>("social_session");
    } catch (e) {
      set({ status: "error", error: friendlyError(e) });
      return;
    }
    if (!s) {
      set({ status: "signed-out" });
      return;
    }
    if (client && session?.userId === s.userId) return;
    get().stop();
    session = s;
    set({ status: "loading", error: null });
    client = createClient(s.url, s.key, {
      accessToken: () => invoke<string>("social_token"),
    });
    const sb = client;
    try {
      const me = await sb.rpc("social_me");
      if (me.error) throw me.error;
      const [fr, pr, ms] = await Promise.all([
        sb.from("friendships").select("requester,addressee,accepted"),
        sb.from("profiles").select("id,name,friend_code,now_playing,seen_at"),
        sb.from("messages").select("*").order("created_at", { ascending: false }).limit(300),
      ]);
      for (const r of [fr, pr, ms]) if (r.error) throw r.error;
      const profiles: Record<string, Profile> = {};
      for (const p of (pr.data ?? []) as Profile[]) profiles[p.id] = p;
      set({
        status: "ready",
        me: me.data as Profile,
        profiles,
        friendships: (fr.data ?? []) as Friendship[],
        messages: ((ms.data ?? []) as Message[]).reverse(),
      });
    } catch (e) {
      const error = friendlyError(e);
      set({ status: /social\.sql/.test(error) ? "no-schema" : "error", error });
      return;
    }

    rowsChannel = sb
      .channel("social-rows")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, ({ new: row }) => {
        const m = row as Message;
        set((st) => {
          if (st.messages.some((x) => x.id === m.id)) return st;
          const unread = { ...st.unread };
          if (m.sender !== session?.userId && st.openChat !== m.sender) unread[m.sender] = (unread[m.sender] ?? 0) + 1;
          return { messages: [...st.messages, m].slice(-500), unread };
        });
        if (m.sender !== session?.userId) {
          const who = get().profiles[m.sender]?.name || "Друг";
          if (get().openChat !== m.sender) useAppStore.getState().pushToast(`${who}: ${m.body || (m.room ? "зовёт слушать вместе" : m.track?.title ?? "")}`);
        }
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "friendships" }, () => void refreshLinks())
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles" }, ({ new: row }) => {
        const p = row as Profile;
        set((st) => ({
          profiles: { ...st.profiles, [p.id]: p },
          me: p.id === session?.userId ? p : st.me,
        }));
      })
      .subscribe();

    stopPresence = startNowPlaying();
  },

  stop: () => {
    stopPresence?.();
    stopPresence = null;
    void get().leaveRoom();
    if (rowsChannel && client) void client.removeChannel(rowsChannel);
    rowsChannel = null;
    client = null;
    session = null;
    set({ status: "off", me: null, profiles: {}, friendships: [], messages: [], unread: {}, room: null });
  },

  setName: async (name) => {
    if (!client || !session) return;
    const clean = name.trim().slice(0, 40);
    const r = await client.from("profiles").update({ name: clean }).eq("id", session.userId).select().single();
    if (r.error) throw new Error(friendlyError(r.error));
    set({ me: r.data as Profile });
  },

  addFriend: async (code) => {
    if (!client) throw new Error("Сначала войдите в синхронизацию");
    const r = await client.rpc("social_add_friend", { code });
    if (r.error) throw new Error(friendlyError(r.error));
    await refreshLinks();
  },

  accept: async (otherId) => {
    if (!client || !session) return;
    const r = await client.from("friendships").update({ accepted: true }).eq("requester", otherId).eq("addressee", session.userId);
    if (r.error) throw new Error(friendlyError(r.error));
    await refreshLinks();
  },

  removeFriend: async (otherId) => {
    if (!client || !session) return;
    const me = session.userId;
    const r = await client
      .from("friendships")
      .delete()
      .or(`and(requester.eq.${me},addressee.eq.${otherId}),and(requester.eq.${otherId},addressee.eq.${me})`);
    if (r.error) throw new Error(friendlyError(r.error));
    await refreshLinks();
  },

  setOpenChat: (id) =>
    set((st) => {
      if (!id) return { openChat: null };
      const unread = { ...st.unread };
      delete unread[id];
      return { openChat: id, unread };
    }),

  send: async (to, body, extra) => {
    if (!client) return;
    const track = extra?.track
      ? {
          id: extra.track.id,
          title: extra.track.title,
          artist: extra.track.artist,
          album: extra.track.album ?? null,
          durationSec: extra.track.durationSec,
          thumbnail: extra.track.thumbnail,
        }
      : null;
    const r = await client
      .from("messages")
      .insert({ recipient: to, body: body.trim().slice(0, 2000), track, room: extra?.room ?? null })
      .select()
      .single();
    if (r.error) throw new Error(friendlyError(r.error));
    const m = r.data as Message;
    set((st) => (st.messages.some((x) => x.id === m.id) ? st : { messages: [...st.messages, m].slice(-500) }));
  },

  createRoom: async () => {
    const code = newRoomCode();
    await enterRoom(code, true);
    return code;
  },

  joinRoom: async (typed) => {
    const code = normalizeRoomCode(typed);
    if (!code) throw new Error("Код комнаты — 10 букв и цифр");
    await enterRoom(code, false);
  },

  leaveRoom: async () => {
    stopHostSync?.();
    stopHostSync = null;
    if (roomChannel && client) await client.removeChannel(roomChannel);
    roomChannel = null;
    if (get().room) set({ room: null });
    void publishNowPlaying();
  },
}));

async function refreshLinks() {
  if (!client) return;
  const [fr, pr] = await Promise.all([
    client.from("friendships").select("requester,addressee,accepted"),
    client.from("profiles").select("id,name,friend_code,now_playing,seen_at"),
  ]);
  if (fr.error || pr.error) return;
  const profiles: Record<string, Profile> = {};
  for (const p of (pr.data ?? []) as Profile[]) profiles[p.id] = p;
  useSocial.setState({ friendships: (fr.data ?? []) as Friendship[], profiles });
}

async function enterRoom(code: string, host: boolean) {
  const st = useSocial.getState();
  if (!client || !session) throw new Error("Сначала войдите в синхронизацию");
  await st.leaveRoom();
  const me = session.userId;
  const name = st.me?.name || session.email.split("@")[0] || "Я";
  const ch = client.channel(`room:${code}`, {
    config: { private: true, broadcast: { self: false }, presence: { key: me } },
  });
  roomChannel = ch;
  ch.on("broadcast", { event: "state" }, ({ payload }) => {
    if (!useSocial.getState().room?.host) void applyHostState(payload as PlayState);
  })
    .on("broadcast", { event: "hello" }, () => {
      if (useSocial.getState().room?.host) void ch.send({ type: "broadcast", event: "state", payload: snapshot() });
    })
    .on("presence", { event: "sync" }, () => {
      const members: RoomMember[] = [];
      for (const [id, metas] of Object.entries(ch.presenceState<{ name: string; host: boolean }>())) {
        const meta = metas[0];
        if (meta) members.push({ id, name: meta.name, host: meta.host });
      }
      useSocial.setState((s) => (s.room ? { room: { ...s.room, members } } : s));
    });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Комната не отвечает")), 10_000);
    ch.subscribe((status, err) => {
      if (status === "SUBSCRIBED") {
        clearTimeout(timer);
        resolve();
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        clearTimeout(timer);
        reject(new Error(err?.message ? friendlyError(err) : "Не удалось подключиться к комнате"));
      }
    });
  });
  await ch.track({ name, host });
  useSocial.setState({ room: { code, host, members: [] } });
  if (host) stopHostSync = startHostSync(ch);
  else await ch.send({ type: "broadcast", event: "hello", payload: {} });
  void publishNowPlaying();
}

/** Host: send the state on every change of track or play/pause, on seeks, and every 5 s. */
function startHostSync(ch: RealtimeChannel): () => void {
  const send = () => void ch.send({ type: "broadcast", event: "state", payload: snapshot() });
  let last = snapshot();
  const unsub = useProgressStore.subscribe((p) => {
    const now = snapshot();
    const jumped = Math.abs(p.currentTime - targetPosition(last, Date.now())) > DRIFT_SEC;
    if (now.track?.id !== last.track?.id || now.playing !== last.playing || jumped) {
      last = now;
      send();
    }
  });
  const timer = setInterval(() => {
    last = snapshot();
    send();
  }, 5000);
  send();
  return () => {
    unsub();
    clearInterval(timer);
  };
}

/** Friends see what the user plays: written on track or play/pause changes, at most every 10 s. */
let lastPublished = "";
async function publishNowPlaying() {
  if (!client || !session) return;
  const app = useAppStore.getState();
  const t = app.playback.track;
  const room = useSocial.getState().room;
  const np: NowPlaying | null = t
    ? {
        id: t.id,
        title: t.title,
        artist: t.artist,
        thumbnail: t.thumbnail,
        playing: useProgressStore.getState().isPlaying,
        room: room?.host ? room.code : null,
      }
    : null;
  const key = JSON.stringify(np);
  if (key === lastPublished) return;
  lastPublished = key;
  await client
    .from("profiles")
    .update({ now_playing: np, seen_at: new Date().toISOString() })
    .eq("id", session.userId);
}

function startNowPlaying(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void publishNowPlaying();
    }, 10_000);
  };
  let lastId = useAppStore.getState().playback.track?.id;
  let lastPlaying = useProgressStore.getState().isPlaying;
  const a = useAppStore.subscribe((s) => {
    if (s.playback.track?.id !== lastId) {
      lastId = s.playback.track?.id;
      schedule();
    }
  });
  const b = useProgressStore.subscribe((p) => {
    if (p.isPlaying !== lastPlaying) {
      lastPlaying = p.isPlaying;
      schedule();
    }
  });
  // "Online" means seen in the last 2 minutes: refresh while the app is open.
  const beat = setInterval(() => {
    lastPublished = "";
    void publishNowPlaying();
  }, 90_000);
  void publishNowPlaying();
  return () => {
    a();
    b();
    clearInterval(beat);
    if (timer) clearTimeout(timer);
  };
}

/** Friends (accepted), incoming requests and outgoing requests, with their profiles. */
export function useFriendLists() {
  const friendships = useSocial((s) => s.friendships);
  const profiles = useSocial((s) => s.profiles);
  const me = useSocial((s) => s.me);
  const myId = me?.id;
  const other = (f: Friendship) => (f.requester === myId ? f.addressee : f.requester);
  const pick = (id: string): Profile => profiles[id] ?? { id, name: "", friend_code: "", now_playing: null, seen_at: "" };
  return {
    friends: friendships.filter((f) => f.accepted).map((f) => pick(other(f))),
    incoming: friendships.filter((f) => !f.accepted && f.addressee === myId).map((f) => pick(f.requester)),
    outgoing: friendships.filter((f) => !f.accepted && f.requester === myId).map((f) => pick(f.addressee)),
  };
}

export const isOnline = (p: Profile) => !!p.seen_at && Date.now() - new Date(p.seen_at).getTime() < 120_000;

// Dev builds: let the browser preview fill the store with sample data.
if ((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV && typeof window !== "undefined") {
  (window as unknown as { __social: typeof useSocial }).__social = useSocial;
}
