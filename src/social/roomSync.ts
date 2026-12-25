/** Listen-together timing: pure logic (no player, no network), so it is unit-tested. */

/** How far a guest may be from the host before it is moved (seconds). */
export const DRIFT_SEC = 0.6;
/** After a seek the player needs time to buffer and report a real position. */
export const SETTLE_MS = 4000;
/** The host sends its state every 5 s; without one for this long it is gone. */
export const HOST_LOST_MS = 16_000;

/**
 * The difference between the host's clock and ours. Two computers can disagree by seconds, so a
 * time stamped by the host means nothing here without it. Measured by ping (the reply with the
 * shortest round trip is the most exact). Hosts on older versions do not answer: then the
 * message that travelled fastest gives the best guess.
 */
export class HostClock {
  private samples: { rtt: number; offset: number }[] = [];
  private guess: number | null = null;

  pong(sentAt: number, hostAt: number, receivedAt: number) {
    const rtt = receivedAt - sentAt;
    if (!Number.isFinite(hostAt) || !(rtt >= 0) || rtt > 5000) return;
    this.samples.push({ rtt, offset: hostAt - (sentAt + receivedAt) / 2 });
    if (this.samples.length > 12) this.samples.shift();
  }

  message(sentAt: number, receivedAt: number) {
    const seen = sentAt - receivedAt;
    if (Number.isFinite(seen)) this.guess = this.guess === null ? seen : Math.max(this.guess, seen);
  }

  /** Add to our clock to get the host's. */
  get offset(): number {
    if (!this.samples.length) return this.guess ?? 0;
    return this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset;
  }
}

/** The player reports its position about twice a second: this fills in the time between. */
export class PositionClock {
  private pos = 0;
  private at = 0;

  report(pos: number, now: number) {
    if (pos === this.pos) return;
    this.pos = pos;
    this.at = now;
  }

  now(now: number, moving: boolean, rate = 1): number {
    // A report older than 1.5 s means the player stands still, whatever it says.
    return moving ? this.pos + (Math.min(1500, Math.max(0, now - this.at)) / 1000) * rate : this.pos;
  }
}

export interface GuestView {
  sameTrack: boolean;
  hostPlaying: boolean;
  /** Where the host is now. */
  want: number;
  /** Track length, 0 when unknown. */
  duration: number;
  playing: boolean;
  buffering: boolean;
  position: number;
  /** The guest paused (or a call did): leave it alone until it plays again. */
  held: boolean;
  /** Since our last load or seek. */
  sinceMoveMs: number;
  /** Seconds the player loses on a seek (learned, see nextLead). */
  lead: number;
}

export type GuestStep = { do: "none" } | { do: "load" | "seek"; at: number } | { do: "play" | "pause" };

export function guestStep(v: GuestView): GuestStep {
  if (v.held) return { do: "none" };
  const lead = v.hostPlaying ? v.lead : 0;
  const at = Math.max(0, v.want + lead);
  if (!v.sameTrack) return { do: "load", at };
  // The last seconds: the host is about to send the next track. Pressing play on a track that
  // ended would start it over.
  if (v.hostPlaying && v.duration > 0 && v.want > v.duration - 2) return { do: "none" };
  if (v.playing !== v.hostPlaying) return { do: v.hostPlaying ? "play" : "pause" };
  if (v.buffering || v.sinceMoveMs < SETTLE_MS) return { do: "none" };
  return Math.abs(v.position - v.want) > DRIFT_SEC ? { do: "seek", at } : { do: "none" };
}

/** After a seek settled: aim further ahead by what we still missed. */
export function nextLead(lead: number, position: number, want: number): number {
  const missed = want - position;
  if (Math.abs(missed) > 3) return lead; // not the seek delay: a stall or a jump
  return Math.min(2.5, Math.max(0, lead + missed));
}
