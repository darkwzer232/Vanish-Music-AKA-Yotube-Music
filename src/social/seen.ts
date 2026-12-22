/** The newest message read in each chat (kept on this device), so unread counts survive a restart. */
interface Row {
  id: number;
  sender: string;
}

const KEY = "vanish.social.seen";
type Seen = { user: string; since: number; chats: Record<string, number> };

export function loadSeen(user: string, newest: number): Seen {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null") as Seen | null;
    if (s && s.user === user && typeof s.since === "number" && s.chats && typeof s.chats === "object") return s;
  } catch {
    // unreadable: start over
  }
  // First run for this account: old messages do not count as new.
  const fresh = { user, since: newest, chats: {} };
  localStorage.setItem(KEY, JSON.stringify(fresh));
  return fresh;
}

export function markSeen(seen: Seen, chat: string, id: number): Seen {
  if ((seen.chats[chat] ?? 0) >= id) return seen;
  const next = { ...seen, chats: { ...seen.chats, [chat]: id } };
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}

export function countUnread(seen: Seen, messages: Row[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of messages) {
    if (m.sender === seen.user) continue;
    if (m.id > Math.max(seen.since, seen.chats[m.sender] ?? 0)) out[m.sender] = (out[m.sender] ?? 0) + 1;
  }
  return out;
}
