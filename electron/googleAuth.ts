import { app, type Session } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export interface DetectedBrowser {
  id: string;
  name: string;
  exePath: string;
}

export interface ExternalAuthProgress {
  active: boolean;
  browserName: string | null;
  status: "idle" | "launching" | "waiting" | "importing" | "success" | "cancelled" | "error";
  message: string | null;
}

export interface CdpCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: string;
}

export function detectSystemBrowsers(): DetectedBrowser[] {
  const results: DetectedBrowser[] = [];
  const seen = new Set<string>();

  const addIfExists = (id: string, name: string, candidates: Array<string | undefined>) => {
    for (const raw of candidates) {
      if (!raw) continue;
      const norm = path.normalize(raw);
      if (seen.has(norm.toLowerCase())) continue;
      try {
        if (fs.existsSync(norm)) {
          seen.add(norm.toLowerCase());
          results.push({ id, name, exePath: norm });
          return;
        }
      } catch {
        // ignore fs error
      }
    }
  };

  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA || "";

    addIfExists("chrome", "Google Chrome", [
      path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      local ? path.join(local, "Google", "Chrome", "Application", "chrome.exe") : undefined,
    ]);

    addIfExists("edge", "Microsoft Edge", [
      path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
      local ? path.join(local, "Microsoft", "Edge", "Application", "msedge.exe") : undefined,
    ]);

    addIfExists("brave", "Brave", [
      path.join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      path.join(pf86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      local ? path.join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe") : undefined,
    ]);

    addIfExists("opera-gx", "Opera GX", [
      local ? path.join(local, "Programs", "Opera GX", "opera.exe") : undefined,
      local ? path.join(local, "Programs", "Opera GX", "launcher.exe") : undefined,
    ]);

    addIfExists("opera", "Opera", [
      local ? path.join(local, "Programs", "Opera", "opera.exe") : undefined,
      path.join(pf, "Opera", "opera.exe"),
    ]);

    addIfExists("vivaldi", "Vivaldi", [
      local ? path.join(local, "Vivaldi", "Application", "vivaldi.exe") : undefined,
      path.join(pf, "Vivaldi", "Application", "vivaldi.exe"),
    ]);

    addIfExists("yandex", "Yandex Browser", [
      local ? path.join(local, "Yandex", "YandexBrowser", "Application", "browser.exe") : undefined,
    ]);
  } else if (process.platform === "darwin") {
    addIfExists("chrome", "Google Chrome", [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ]);
    addIfExists("edge", "Microsoft Edge", [
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ]);
    addIfExists("brave", "Brave", [
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    ]);
  } else {
    addIfExists("chrome", "Google Chrome", ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"]);
    addIfExists("chromium", "Chromium", ["/usr/bin/chromium", "/usr/bin/chromium-browser"]);
    addIfExists("edge", "Microsoft Edge", ["/usr/bin/microsoft-edge"]);
    addIfExists("brave", "Brave", ["/usr/bin/brave-browser"]);
  }

  return results;
}

export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

export function mapSameSite(raw?: string): "unspecified" | "no_restriction" | "lax" | "strict" {
  const s = (raw || "").toLowerCase();
  if (s === "none" || s === "no_restriction") return "no_restriction";
  if (s === "lax") return "lax";
  if (s === "strict") return "strict";
  return "no_restriction";
}

export class ExternalBrowserAuthManager {
  private ytmSession: Session;
  private onProgress: (state: ExternalAuthProgress) => void;
  private onAuthSuccess: () => void;

  private child: ChildProcess | null = null;
  private ws: WebSocket | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private profileDir: string | null = null;
  private reqId = 1;
  private pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void }
  >();
  private state: ExternalAuthProgress = {
    active: false,
    browserName: null,
    status: "idle",
    message: null,
  };
  private stopping = false;

  constructor(
    ytmSession: Session,
    onProgress: (state: ExternalAuthProgress) => void,
    onAuthSuccess: () => void
  ) {
    this.ytmSession = ytmSession;
    this.onProgress = onProgress;
    this.onAuthSuccess = onAuthSuccess;
  }

  public getProgress(): ExternalAuthProgress {
    return { ...this.state };
  }

  private setProgress(next: ExternalAuthProgress) {
    this.state = next;
    this.onProgress(this.getProgress());
  }

  private cdpCall(method: string, params: Record<string, unknown> = {}): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("CDP WebSocket is not open"));
        return;
      }
      const id = this.reqId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 6000);

      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  public async start(browserId?: string): Promise<ExternalAuthProgress> {
    await this.cleanup(false);
    this.stopping = false;

    const browsers = detectSystemBrowsers();
    if (!browsers.length) {
      this.setProgress({
        active: false,
        browserName: null,
        status: "error",
        message: "No Chromium browser (Chrome / Edge / Brave) found on this PC",
      });
      return this.getProgress();
    }

    const chosen = (browserId && browsers.find((b) => b.id === browserId)) || browsers[0];
    this.setProgress({
      active: true,
      browserName: chosen.name,
      status: "launching",
      message: `Launching ${chosen.name}...`,
    });

    const port = await findFreePort();
    const profileDir = path.join(
      app.getPath("appData"),
      "vanish-sound",
      `auth-browser-${Date.now()}`
    );
    fs.mkdirSync(profileDir, { recursive: true });
    this.profileDir = profileDir;

    const loginUrl =
      "https://accounts.google.com/ServiceLogin?ltmpl=music&service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26next%3Dhttps%253A%252F%252Fmusic.youtube.com%252F";

    const args = [
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${port}`,
      `--app=${loginUrl}`,
      "--window-size=520,720",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-default-apps",
      "--disable-sync",
    ];

    try {
      this.child = spawn(chosen.exePath, args, {
        stdio: "ignore",
        windowsHide: false,
      });
    } catch (err) {
      await this.cleanup(false);
      this.setProgress({
        active: false,
        browserName: chosen.name,
        status: "error",
        message: String(err),
      });
      return this.getProgress();
    }

    this.child.once("exit", () => {
      if (!this.stopping && this.state.active && this.state.status !== "success") {
        void this.cleanup(false).then(() => {
          this.setProgress({
            active: false,
            browserName: chosen.name,
            status: "cancelled",
            message: null,
          });
        });
      }
    });

    // Wait for browser-level CDP endpoint (/json/version) — never attaches DevTools to the login tab!
    let browserWsUrl: string | null = null;
    for (let i = 0; i < 40; i++) {
      if (this.stopping || !this.child || this.child.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 250));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (res.ok) {
          const data = (await res.json()) as { webSocketDebuggerUrl?: string };
          if (data.webSocketDebuggerUrl) {
            browserWsUrl = data.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // retry while browser starts
      }
    }

    if (!browserWsUrl || this.stopping) {
      await this.cleanup(true);
      if (!this.stopping) {
        this.setProgress({
          active: false,
          browserName: chosen.name,
          status: "error",
          message: `Could not connect to ${chosen.name} login window`,
        });
      }
      return this.getProgress();
    }

    try {
      const ws = new WebSocket(browserWsUrl);
      this.ws = ws;
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("CDP connect timeout")), 6000);
        ws.onopen = () => {
          clearTimeout(t);
          resolve();
        };
        ws.onerror = () => {
          clearTimeout(t);
          reject(new Error("CDP WebSocket error"));
        };
      });

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (typeof msg.id === "number" && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id)!;
            this.pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error.message || "CDP error"));
            else p.resolve(msg.result);
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        for (const [, p] of this.pending) p.reject(new Error("CDP closed"));
        this.pending.clear();
      };
    } catch (err) {
      await this.cleanup(true);
      this.setProgress({
        active: false,
        browserName: chosen.name,
        status: "error",
        message: String(err),
      });
      return this.getProgress();
    }

    this.setProgress({
      active: true,
      browserName: chosen.name,
      status: "waiting",
      message: null,
    });

    // Poll browser-level Storage.getCookies until user completes sign-in and reaches YouTube Music
    const checkLoop = async () => {
      if (this.stopping || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      try {
        const res = await this.cdpCall("Storage.getCookies", {});
        const cookies: CdpCookie[] = Array.isArray(res?.cookies) ? res.cookies : [];

        const ytCookies = cookies.filter(
          (c) =>
            c.domain.endsWith("youtube.com") ||
            c.domain.endsWith("google.com")
        );

        const hasSapisid = ytCookies.some(
          (c) =>
            c.domain.endsWith("youtube.com") &&
            (c.name === "SAPISID" || c.name === "__Secure-3PAPISID")
        );
        const hasSid = ytCookies.some(
          (c) =>
            c.domain.endsWith("youtube.com") &&
            (c.name === "SID" || c.name === "__Secure-3PSID" || c.name === "LOGIN_INFO")
        );

        let landedOnYtm = false;
        try {
          const listRes = await fetch(`http://127.0.0.1:${port}/json/list`);
          if (listRes.ok) {
            const tabs = (await listRes.json()) as Array<{ url?: string }>;
            landedOnYtm = tabs.some(
              (tab) => typeof tab.url === "string" && tab.url.startsWith("https://music.youtube.com")
            );
          }
        } catch {
          // ignore
        }

        if (hasSapisid && (hasSid || landedOnYtm)) {
          this.setProgress({
            active: true,
            browserName: chosen.name,
            status: "importing",
            message: null,
          });

          // Give YouTube Music 900ms to finish writing __Secure-1PAPISID / LOGIN_INFO cookies
          await new Promise((r) => setTimeout(r, 900));
          let finalCookies = ytCookies;
          try {
            const finalRes = await this.cdpCall("Storage.getCookies", {});
            if (Array.isArray(finalRes?.cookies)) {
              finalCookies = finalRes.cookies.filter(
                (c: CdpCookie) =>
                  c.domain.endsWith("youtube.com") || c.domain.endsWith("google.com")
              );
            }
          } catch {
            // use already captured cookies
          }

          const imported = await this.importCdpCookies(finalCookies);
          if (imported > 0) {
            this.stopping = true;
            try {
              await this.cdpCall("Browser.close", {});
            } catch {
              // ignore
            }
            await this.cleanup(true);
            this.setProgress({
              active: false,
              browserName: chosen.name,
              status: "success",
              message: null,
            });
            this.onAuthSuccess();
            return;
          }
        }
      } catch {
        // transient while navigating
      }

      if (!this.stopping) {
        this.pollTimer = setTimeout(() => void checkLoop(), 1200);
      }
    };

    this.pollTimer = setTimeout(() => void checkLoop(), 1500);
    return this.getProgress();
  }

  private async importCdpCookies(cookies: CdpCookie[]): Promise<number> {
    let imported = 0;
    const fallbackExpiry = Math.floor(Date.now() / 1000) + 365 * 86400;

    for (const c of cookies) {
      if (!c.name || !c.value) continue;
      const cleanDomain = c.domain.startsWith(".") ? c.domain.slice(1) : c.domain;
      const scheme = c.secure ? "https" : "http";
      const cookieUrl = `${scheme}://${cleanDomain}${c.path || "/"}`;

      const details: Electron.CookiesSetDetails = {
        url: cookieUrl,
        name: c.name,
        value: c.value,
        path: c.path || "/",
        secure: Boolean(c.secure || c.name.startsWith("__Secure-") || c.name.startsWith("__Host-")),
        httpOnly: Boolean(c.httpOnly),
        sameSite: mapSameSite(c.sameSite),
        expirationDate: c.expires && c.expires > 0 ? c.expires : fallbackExpiry,
      };

      // RFC 6265: __Host- cookies must NOT have a Domain attribute
      if (!c.name.startsWith("__Host-")) {
        details.domain = c.domain;
      }

      try {
        await this.ytmSession.cookies.set(details);
        imported += 1;
      } catch {
        // ignore restricted cookie entries
      }
    }

    return imported;
  }

  public async cancel(): Promise<void> {
    this.stopping = true;
    try {
      await this.cdpCall("Browser.close", {});
    } catch {
      // ignore
    }
    await this.cleanup(true);
    this.setProgress({
      active: false,
      browserName: this.state.browserName,
      status: "cancelled",
      message: null,
    });
  }

  private async cleanup(killChild: boolean): Promise<void> {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    for (const [, p] of this.pending) p.reject(new Error("Cleaned up"));
    this.pending.clear();

    if (killChild && this.child && this.child.exitCode === null) {
      try {
        this.child.kill();
      } catch {
        // ignore
      }
    }
    this.child = null;

    const dir = this.profileDir;
    this.profileDir = null;
    if (dir) {
      // Delay temp profile cleanup slightly so browser releases file handles on Windows
      setTimeout(() => {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          // ignore locked temp cleanup
        }
      }, 1200);
    }
  }

  public destroy() {
    this.stopping = true;
    void this.cleanup(true);
  }
}
