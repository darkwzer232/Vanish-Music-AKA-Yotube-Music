import { beforeEach, describe, expect, it } from "vitest";
import { countUnread, loadSeen, markSeen } from "../src/social/seen";

const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
});

describe("unread messages", () => {
  beforeEach(() => store.clear());
  const msgs = [
    { id: 1, sender: "a" },
    { id: 2, sender: "me" },
    { id: 3, sender: "a" },
    { id: 4, sender: "b" },
  ];

  it("counts nothing old on the first run", () => {
    expect(countUnread(loadSeen("me", 4), msgs)).toEqual({});
  });
  it("remembers what was read after a restart", () => {
    loadSeen("me", 0);
    markSeen(loadSeen("me", 4), "a", 3);
    expect(countUnread(loadSeen("me", 4), msgs)).toEqual({ b: 1 });
  });
  it("starts over for another account", () => {
    loadSeen("me", 0);
    expect(countUnread(loadSeen("other", 4), msgs)).toEqual({});
  });
});
