/**
 * Sign in to a website inside the user's real Chrome / Edge / Brave and copy the resulting
 * cookies into an Electron session.
 *
 * Why: Google (and therefore "Continue with Google" on SoundCloud, Spotify, …) refuses to sign in
 * inside embedded app windows ("This browser or app may not be secure"). A real browser with a
 * throw-away profile is accepted. The profile is deleted afterwards; only cookies of the target
 * site are copied, and only into the given session partition.
 */
import { app, type Session } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { detectSystemBrowsers, findFreePort, mapSameSite, type CdpCookie } from "./googleAuth";

export class NoSystemBrowserError extends Error {}

export interface SystemBrowserLoginOptions {
  /** Page opened in the login window */
  startUrl: string;
  /** Cookies whose domain ends with one of these are copied (e.g. ["soundcloud.com"]) */
  cookieDomains: string[];
  /** Signed in once this returns true for the browser's cookies */
  isSignedIn: (cookies: CdpCookie[]) => boolean;
  /** Where the cookies go */
  target: Session;
  /** Give up after this long (ms) */
  timeoutMs?: number;
}

const POLL_MS = 1200;

export async function loginInSystemBrowser(opts: SystemBrowserLoginOptions): Promise<void> {
  const browsers = detectSystemBrowsers();
  if (!browsers.length) throw new NoSystemBrowserError("Не найден Chrome, Edge или Brave");
  const browser = browsers[0];

  const port = await findFreePort();
  const profileDir = path.join(app.getPath("appData"), "vanish-sound", `login-browser-${Date.now()}`);
  fs.mkdirSync(profileDir, { recursive: true });

  let child: ChildProcess | null = null;
  let ws: WebSocket | null = null;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let reqId = 1;

  const cdp = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<any>((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return reject(new Error("CDP closed"));
      const id = reqId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 6000);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const cleanup = () => {
    try {
      ws?.close();
    } catch {
      // ignore
    }
    for (const [, p] of pending) p.reject(new Error("closed"));
    pending.clear();
    if (child && child.exitCode === null) {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
    // Windows keeps the profile locked for a moment after the browser exits
    setTimeout(() => {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }, 1500);
  };

  try {
    child = spawn(
      browser.exePath,
      [
        `--user-data-dir=${profileDir}`,
        `--remote-debugging-port=${port}`,
        `--app=${opts.startUrl}`,
        "--window-size=560,760",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-default-apps",
        "--disable-sync",
      ],
      { stdio: "ignore", windowsHide: false }
    );
    let exited = false;
    child.once("exit", () => {
      exited = true;
    });

    // Browser-level DevTools endpoint (never attached to the login tab itself)
    let wsUrl: string | null = null;
    for (let i = 0; i < 60 && !exited; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (res.ok) {
          wsUrl = ((await res.json()) as { webSocketDebuggerUrl?: string }).webSocketDebuggerUrl || null;
          if (wsUrl) break;
        }
      } catch {
        // browser still starting
      }
    }
    if (!wsUrl) throw new Error(`Не удалось открыть окно входа в ${browser.name}`);

    const sock = new WebSocket(wsUrl);
    ws = sock;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("CDP connect timeout")), 6000);
      sock.onopen = () => {
        clearTimeout(t);
        resolve();
      };
      sock.onerror = () => {
        clearTimeout(t);
        reject(new Error("CDP connect error"));
      };
    });
    sock.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        const p = typeof msg.id === "number" ? pending.get(msg.id) : undefined;
        if (!p) return;
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || "CDP error"));
        else p.resolve(msg.result);
      } catch {
        // ignore
      }
    };

    const deadline = Date.now() + (opts.timeoutMs ?? 10 * 60_000);
    const matches = (c: CdpCookie) => opts.cookieDomains.some((d) => c.domain.replace(/^\./, "").endsWith(d));
    while (Date.now() < deadline) {
      if (exited) throw new Error("Окно входа закрыто");
      await new Promise((r) => setTimeout(r, POLL_MS));
      let cookies: CdpCookie[] = [];
      try {
        const res = await cdp("Storage.getCookies");
        cookies = Array.isArray(res?.cookies) ? res.cookies : [];
      } catch {
        continue; // navigating
      }
      if (!opts.isSignedIn(cookies)) continue;

      // Let the site finish writing its cookies, then copy the final set
      await new Promise((r) => setTimeout(r, 1000));
      try {
        const res = await cdp("Storage.getCookies");
        if (Array.isArray(res?.cookies)) cookies = res.cookies;
      } catch {
        // keep what we have
      }
      await importCookies(opts.target, cookies.filter(matches));
      try {
        await cdp("Browser.close");
      } catch {
        // ignore
      }
      return;
    }
    throw new Error("Время ожидания входа истекло");
  } finally {
    cleanup();
  }
}

async function importCookies(target: Session, cookies: CdpCookie[]) {
  const fallbackExpiry = Math.floor(Date.now() / 1000) + 365 * 86400;
  for (const c of cookies) {
    if (!c.name || !c.value) continue;
    const host = c.domain.replace(/^\./, "");
    const details: Electron.CookiesSetDetails = {
      url: `${c.secure ? "https" : "http"}://${host}${c.path || "/"}`,
      name: c.name,
      value: c.value,
      path: c.path || "/",
      secure: Boolean(c.secure || c.name.startsWith("__Secure-") || c.name.startsWith("__Host-")),
      httpOnly: Boolean(c.httpOnly),
      sameSite: mapSameSite(c.sameSite),
      expirationDate: c.expires && c.expires > 0 ? c.expires : fallbackExpiry,
    };
    if (!c.name.startsWith("__Host-")) details.domain = c.domain;
    try {
      await target.cookies.set(details);
    } catch {
      // restricted cookie
    }
  }
}
