/**
 * Open a site in a hidden window and watch the data requests its own scripts make.
 *
 * Spotify's web player and SoundCloud's site both load everything (liked songs, playlists) from
 * JSON endpoints. Watching those requests gives us the exact URL, headers and query format the
 * site currently uses, which we can then replay page by page. Much sturdier than scraping the
 * rendered page, and it follows the site when it changes its query versions.
 */
import { BrowserWindow } from "electron";

export interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  postData: string | null;
  /** Response body text, once loaded (only for requests that finished while watching) */
  response: string | null;
  status: number | null;
}

const CHROME_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${
  process.versions.chrome || "134.0.0.0"
} Safari/537.36`;

export class PageCapture {
  readonly requests: CapturedRequest[] = [];
  private win: BrowserWindow;
  private pending = new Map<string, CapturedRequest>();
  private waiters = new Set<() => void>();

  private constructor(win: BrowserWindow, private match: (url: string) => boolean) {
    this.win = win;
  }

  static async open(partition: string, match: (url: string) => boolean): Promise<PageCapture> {
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    });
    win.webContents.setAudioMuted(true);
    win.webContents.setUserAgent(CHROME_UA);
    const cap = new PageCapture(win, match);
    await win.loadURL("data:text/html,<title>-</title>").catch(() => {});
    const dbg = win.webContents.debugger;
    dbg.attach("1.3");
    dbg.on("message", (_e, method, p: any) => void cap.onCdp(method, p));
    await dbg.sendCommand("Network.enable", { maxResourceBufferSize: 20_000_000, maxTotalBufferSize: 60_000_000 });
    return cap;
  }

  private async onCdp(method: string, p: any) {
    if (method === "Network.requestWillBeSent") {
      const req = p.request;
      if (!req || req.method === "OPTIONS" || !this.match(req.url)) return;
      const entry: CapturedRequest = {
        url: req.url,
        method: req.method,
        headers: { ...(req.headers || {}) },
        postData: typeof req.postData === "string" ? req.postData : null,
        response: null,
        status: null,
      };
      this.pending.set(p.requestId, entry);
      this.requests.push(entry);
    } else if (method === "Network.responseReceived") {
      const entry = this.pending.get(p.requestId);
      if (entry) entry.status = p.response?.status ?? null;
    } else if (method === "Network.loadingFinished") {
      const entry = this.pending.get(p.requestId);
      if (!entry) return;
      this.pending.delete(p.requestId);
      try {
        const res = await this.win.webContents.debugger.sendCommand("Network.getResponseBody", { requestId: p.requestId });
        entry.response = res.base64Encoded ? Buffer.from(res.body, "base64").toString("utf8") : res.body;
      } catch {
        // body evicted or not available
      }
      for (const w of this.waiters) w();
    }
  }

  goto(url: string) {
    if (this.win.isDestroyed()) return;
    void this.win.loadURL(url).catch(() => {});
  }

  evaluate<T>(code: string): Promise<T> {
    if (this.win.isDestroyed()) return Promise.reject(new Error("closed"));
    return this.win.webContents.executeJavaScript(code) as Promise<T>;
  }

  currentUrl(): string {
    return this.win.isDestroyed() ? "" : this.win.webContents.getURL();
  }

  /** Resolve with the first value `pick` returns for the captured requests, or null on timeout. */
  waitFor<T>(pick: (reqs: CapturedRequest[]) => T | null | undefined, timeoutMs: number): Promise<T | null> {
    return new Promise((resolve) => {
      const check = () => {
        const v = pick(this.requests);
        if (v != null) {
          done(v);
          return true;
        }
        return false;
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      const done = (v: T | null) => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
        resolve(v);
      };
      const waiter = () => void check();
      if (check()) return;
      this.waiters.add(waiter);
    });
  }

  close() {
    this.waiters.clear();
    if (!this.win.isDestroyed()) {
      try {
        this.win.webContents.debugger.detach();
      } catch {
        // ignore
      }
      this.win.destroy();
    }
  }
}

/** Headers worth replaying from main: auth and the site's client identity, nothing browser-managed. */
export function replayHeaders(h: Record<string, string>, keep: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    if (keep.includes(k.toLowerCase())) out[k.toLowerCase()] = v;
  }
  return out;
}
