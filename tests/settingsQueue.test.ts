import { describe, expect, it } from "vitest";
import { createSettingsQueue } from "../src/lib/settingsQueue";
import type { AppSettings } from "../src/types/music";

/** A store whose saves finish only when the test says so. */
function rig() {
  let stored = { fontFamily: "theme", language: "ru", motion: "full" } as AppSettings;
  let shown = stored;
  const failures: unknown[] = [];
  const running: Array<{ done: () => void; fail: () => void }> = [];
  const writes: AppSettings[] = [];
  const queue = createSettingsQueue({
    current: () => shown,
    load: async () => ({ ...stored }),
    save: (next) =>
      new Promise((resolve, reject) => {
        writes.push(next);
        running.push({
          done: () => {
            stored = next;
            resolve(next);
          },
          fail: () => reject(new Error("disk")),
        });
      }),
    show: (s) => (shown = s),
    failed: (err) => failures.push(err),
  });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return {
    queue, failures, running, writes, tick,
    shown: () => shown,
    stored: () => stored,
    /** Another device's change, already merged and stored. */
    remote: (patch: Partial<AppSettings>) => {
      stored = { ...stored, ...patch };
      shown = queue.withUnsaved(stored);
    },
  };
}

describe("settings queue", () => {
  it("shows a change before it is saved", () => {
    const r = rig();
    void r.queue.change((s) => ({ ...s, fontFamily: "Golos" }));
    expect(r.shown().fontFamily).toBe("Golos");
  });

  it("keeps another device's change that arrives between two saves", async () => {
    const r = rig();
    void r.queue.change((s) => ({ ...s, fontFamily: "Golos" }));
    await r.tick();
    const second = r.queue.change((s) => ({ ...s, motion: "off" }));
    r.running[0].done();
    r.remote({ language: "en", fontFamily: "Golos" });
    expect(r.shown()).toMatchObject({ language: "en", motion: "off" });
    await r.tick();
    r.remote({ language: "en" });
    r.running[1].done();
    expect(await second).toBe(true);
    expect(r.shown()).toMatchObject({ fontFamily: "Golos", motion: "off" });
  });

  it("writes quick changes together and answers for each", async () => {
    const r = rig();
    const all = ["a", "b", "c"].map((f) => r.queue.change((s) => ({ ...s, fontFamily: f })));
    await r.tick();
    r.running[0].done();
    expect(await Promise.all(all)).toEqual([true, true, true]);
    expect(r.writes.map((w) => w.fontFamily)).toEqual(["c"]);
  });

  it("goes back to what is stored when saving fails, and works again after", async () => {
    const r = rig();
    const bad = r.queue.change((s) => ({ ...s, fontFamily: "Golos" }));
    await r.tick();
    const waiting = r.queue.settled();
    r.running[0].fail();
    expect(await bad).toBe(false);
    expect(await waiting).toBe(false);
    expect(r.shown().fontFamily).toBe("theme");
    expect(r.failures).toHaveLength(1);
    expect(await r.queue.settled()).toBe(true);
    const good = r.queue.change((s) => ({ ...s, motion: "calm" }));
    await r.tick();
    r.running[1].done();
    expect(await good).toBe(true);
    expect(r.stored().motion).toBe("calm");
  });
});
