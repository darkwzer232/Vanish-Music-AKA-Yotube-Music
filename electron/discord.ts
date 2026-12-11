import net from "node:net";
import crypto from "node:crypto";
import type { Track } from "./types";

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;

export interface DiscordStatus {
  connected: boolean;
  username: string | null;
  error: string | null;
}

export class DiscordRpcManager {
  private enabled: boolean;
  private clientId: string;
  private socket: net.Socket | null = null;
  private connectPromise: Promise<boolean> | null = null;
  private lastConnectAttempt = 0;
  private ready = false;
  private lastTrackId = "";
  private lastPlaying = false;
  private lastSentAt = 0;
  private lastTrack: { track: Track; isPlaying: boolean; currentTime: number; duration: number } | null = null;
  private status: DiscordStatus = { connected: false, username: null, error: null };
  private onStatusChange?: (status: DiscordStatus) => void;

  constructor(
    enabled: boolean,
    clientId: string,
    onStatusChange?: (status: DiscordStatus) => void
  ) {
    this.enabled = enabled;
    this.clientId = clientId;
    this.onStatusChange = onStatusChange;
  }

  public getStatus(): DiscordStatus {
    return { ...this.status };
  }

  private setStatus(next: DiscordStatus) {
    if (
      this.status.connected === next.connected &&
      this.status.username === next.username &&
      this.status.error === next.error
    ) {
      return;
    }
    this.status = next;
    this.onStatusChange?.(this.getStatus());
  }

  public configure(enabled: boolean, clientId: string) {
    const cleanId = clientId.trim();
    const changed = this.clientId !== cleanId;
    this.enabled = enabled;
    this.clientId = cleanId;

    if (!enabled) {
      this.clear();
      this.disconnect();
      this.setStatus({ connected: false, username: null, error: null });
      return;
    }

    if (changed) {
      this.disconnect();
    }

    if (this.lastTrack) {
      void this.updateTrack(
        this.lastTrack.track,
        this.lastTrack.isPlaying,
        this.lastTrack.currentTime,
        this.lastTrack.duration,
        true
      );
    } else {
      void this.ensureConnected(true);
    }
  }

  private encodePacket(op: number, payload: unknown): Buffer {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const header = Buffer.alloc(8);
    header.writeInt32LE(op, 0);
    header.writeInt32LE(body.length, 4);
    return Buffer.concat([header, body]);
  }

  public async ensureConnected(force = false): Promise<boolean> {
    if (!this.enabled) return false;
    if (this.ready && this.socket && !this.socket.destroyed) return true;
    if (this.connectPromise) return this.connectPromise;
    if (!this.clientId) {
      this.setStatus({ connected: false, username: null, error: "Client ID is empty" });
      return false;
    }

    const nowMs = Date.now();
    if (!force && nowMs - this.lastConnectAttempt < 10_000) {
      return false;
    }
    this.lastConnectAttempt = nowMs;

    this.connectPromise = (async () => {
      let lastErr = "Discord Desktop is not running";

      for (let i = 0; i < 10; i++) {
        const pipePath =
          process.platform === "win32"
            ? `\\\\?\\pipe\\discord-ipc-${i}`
            : `/tmp/discord-ipc-${i}`;
        const res = await this.tryConnect(pipePath);
        if (res.ok) {
          return true;
        }
        if (res.error) lastErr = res.error;
      }

      this.setStatus({ connected: false, username: null, error: lastErr });
      return false;
    })();

    try {
      return await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  private tryConnect(pipePath: string): Promise<{ ok: boolean; error?: string }> {
    return new Promise((resolve) => {
      const sock = net.createConnection(pipePath);
      let settled = false;
      let recvBuf = Buffer.alloc(0);

      const finish = (res: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };

      const timer = setTimeout(() => {
        sock.destroy();
        finish({ ok: false });
      }, 1500);

      sock.once("connect", () => {
        sock.write(
          this.encodePacket(OP_HANDSHAKE, {
            v: 1,
            client_id: this.clientId,
          })
        );
      });

      sock.on("data", (chunk: Buffer) => {
        recvBuf = Buffer.concat([recvBuf, chunk]);
        while (recvBuf.length >= 8) {
          const op = recvBuf.readInt32LE(0);
          const len = recvBuf.readInt32LE(4);
          if (len < 0 || len > 1024 * 1024) {
            sock.destroy();
            finish({ ok: false, error: "Malformed Discord IPC frame" });
            return;
          }
          if (recvBuf.length < 8 + len) break;

          const bodyStr = recvBuf.subarray(8, 8 + len).toString("utf8");
          recvBuf = recvBuf.subarray(8 + len);

          let msg: any = {};
          try {
            msg = JSON.parse(bodyStr);
          } catch {
            // ignore non-json
          }

          if (op === OP_PING) {
            try {
              sock.write(this.encodePacket(OP_PONG, msg));
            } catch {
              // ignore
            }
          } else if (op === OP_CLOSE) {
            const errMsg = msg?.message
              ? `${msg.code || ""} ${msg.message}`.trim()
              : "Discord closed IPC connection";
            sock.destroy();
            finish({ ok: false, error: errMsg });
            return;
          } else if (op === OP_FRAME) {
            if (msg?.evt === "READY") {
              this.socket = sock;
              this.ready = true;
              const uname = msg?.data?.user?.username || msg?.data?.user?.global_name || "Discord";
              this.setStatus({ connected: true, username: uname, error: null });
              finish({ ok: true });
            } else if (msg?.evt === "ERROR") {
              const errMsg = msg?.data?.message || "Discord RPC error";
              this.setStatus({ connected: this.ready, username: this.status.username, error: errMsg });
            } else if (msg?.cmd === "SET_ACTIVITY" && this.status.error) {
              this.setStatus({ connected: this.ready, username: this.status.username, error: null });
            }
          }
        }
      });

      // .on (not .once): a second "error" on a live socket with no listener crashes the main process
      sock.on("error", () => {
        sock.destroy();
        finish({ ok: false });
      });

      sock.once("close", () => {
        if (this.socket === sock) {
          this.socket = null;
          this.ready = false;
          this.setStatus({ connected: false, username: null, error: null });
        }
        finish({ ok: false });
      });
    });
  }

  private sendFrame(payload: unknown): boolean {
    if (!this.socket || this.socket.destroyed || !this.ready) return false;
    try {
      this.socket.write(this.encodePacket(OP_FRAME, payload));
      return true;
    } catch {
      this.disconnect();
      return false;
    }
  }

  public clear() {
    if (this.ready && this.socket && !this.socket.destroyed) {
      this.sendFrame({
        cmd: "SET_ACTIVITY",
        args: { pid: process.pid, activity: null },
        nonce: crypto.randomUUID(),
      });
    }
    this.lastTrackId = "";
    this.lastPlaying = false;
  }

  public disconnect() {
    if (this.socket) {
      try {
        this.socket.write(this.encodePacket(OP_CLOSE, {}));
        this.socket.destroy();
      } catch {
        // ignore
      }
      this.socket = null;
      this.ready = false;
    }
  }

  public async updateTrack(
    track: Track,
    isPlaying: boolean,
    currentTime: number,
    duration: number,
    force = false
  ): Promise<boolean> {
    this.lastTrack = { track, isPlaying, currentTime, duration };
    if (!this.enabled || !this.clientId) return false;

    const now = Math.floor(Date.now() / 1000);
    const changed = this.lastTrackId !== track.id || this.lastPlaying !== isPlaying;
    if (!force && !changed && now - this.lastSentAt < 12) return true;

    const ok = await this.ensureConnected(force);
    if (!ok) {
      this.lastSentAt = now;
      return false;
    }

    const safeStr = (s: string, fallback: string) => {
      const t = (s || fallback).trim();
      return t.length < 2 ? `${t}\u3164` : t.slice(0, 120);
    };

    const details = safeStr(track.title, "Vanish Sound");
    const state = safeStr(isPlaying ? track.artist : `${track.artist} · Paused`, "YouTube Music");
    const largeText = safeStr(track.album || "Vanish Sound", "Vanish Sound");
    const ytmUrl = `https://music.youtube.com/watch?v=${encodeURIComponent(track.id)}`;

    const assets: Record<string, string> = {
      large_text: largeText,
    };
    const thumb =
      track.thumbnail && track.thumbnail.startsWith("http") && track.thumbnail.length <= 256
        ? track.thumbnail
        : `https://i.ytimg.com/vi/${encodeURIComponent(track.id)}/hqdefault.jpg`;
    assets.large_image = thumb;

    const activity: Record<string, unknown> = {
      type: 2, // Listening
      status_display_type: 1, // Display artist/details cleanly in member list
      details,
      state,
      assets,
      buttons: [{ label: "Listen on YouTube Music", url: ytmUrl }],
    };

    if (isPlaying && duration > 1) {
      const start = now - Math.max(0, Math.floor(currentTime));
      activity.timestamps = {
        start,
        end: start + Math.max(1, Math.floor(duration)),
      };
    }

    const sent = this.sendFrame({
      cmd: "SET_ACTIVITY",
      args: { pid: process.pid, activity },
      nonce: crypto.randomUUID(),
    });

    if (sent) {
      this.lastTrackId = track.id;
      this.lastPlaying = isPlaying;
      this.lastSentAt = now;
    }
    return sent;
  }
}
