import { BrowserWindow, screen } from "electron";
import path from "node:path";
import type { DynamicIslandConfig } from "./types";

export const ISLAND_WIN_WIDTH = 460;
export const ISLAND_WIN_HEIGHT = 212;

interface PillRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const HOVER_POLL_MS = 90;

export class DynamicIslandWindow {
  public win: BrowserWindow | null = null;
  private isDev: boolean;
  private isQuitting = false;

  // Click-through is owned here, not by the page. The page used to rely on Electron's
  // `forward: true` to get a pointerenter while the window ignored the mouse, but on Windows
  // that is a global low-level mouse hook which the OS silently removes whenever the main
  // process is busy for ~300 ms. After that the island never became clickable again and every
  // button "stopped working". Now the cursor is polled and compared with the pill's rectangle.
  private pillRect: PillRect | null = null;
  private ignoring = true;
  private cursorInside = false;
  private hold = false;
  private hoverTimer: NodeJS.Timeout | null = null;

  constructor(isDev: boolean) {
    this.isDev = isDev;
  }

  private computeOrigin(cfg: DynamicIslandConfig): { x: number; y: number } {
    const display = screen.getPrimaryDisplay();
    const { x: dx, y: dy, width: dw, height: dh } = display.workArea;
    const marginX = 20;
    const offsetY = Math.max(0, Math.min(80, Number(cfg.offsetY ?? 8)));

    let x = dx + Math.round((dw - ISLAND_WIN_WIDTH) / 2);
    let y = dy + offsetY;

    if (cfg.position === "top-left") {
      x = dx + marginX;
    } else if (cfg.position === "top-right") {
      x = dx + dw - ISLAND_WIN_WIDTH - marginX;
    } else if (cfg.position === "bottom-center") {
      x = dx + Math.round((dw - ISLAND_WIN_WIDTH) / 2);
      y = dy + dh - ISLAND_WIN_HEIGHT - offsetY;
    }

    return { x, y };
  }

  public create(cfg: DynamicIslandConfig, onLoaded?: () => void) {
    if (this.win && !this.win.isDestroyed()) {
      this.applyConfig(cfg);
      onLoaded?.();
      return;
    }

    const { x, y } = this.computeOrigin(cfg);

    // Electron 35.2.1 + frameless transparent overlay flags (eliminates Win11 24H2 DWM white bar #46882)
    this.win = new BrowserWindow({
      x,
      y,
      width: ISLAND_WIN_WIDTH,
      height: ISLAND_WIN_HEIGHT,
      frame: false,
      transparent: true,
      thickFrame: false,
      focusable: false,
      roundedCorners: false,
      backgroundColor: "#00000000",
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      fullscreenable: false,
      hasShadow: false,
      title: "",
      show: false,
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });

    this.win.setAlwaysOnTop(true, "screen-saver");
    this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.win.setIgnoreMouseEvents(true, { forward: true });
    this.ignoring = true;
    this.startHoverWatch();

    // Defensive Windows 11 DWM blur guard
    this.win.on("blur", () => {
      if (this.win && !this.win.isDestroyed()) {
        this.win.setMaximizable(false);
      }
    });

    this.win.on("close", (e) => {
      if (!this.isQuitting) {
        e.preventDefault();
        this.win?.hide();
      }
    });

    this.win.webContents.on("did-finish-load", () => {
      onLoaded?.();
    });

    this.win.once("ready-to-show", () => {
      if (cfg.enabled) {
        this.win?.showInactive();
      }
      onLoaded?.();
    });

    if (this.isDev) {
      void this.win.loadURL("http://127.0.0.1:1420/island.html");
    } else {
      void this.win.loadFile(path.join(__dirname, "..", "dist", "island.html"));
    }
  }

  public positionWindow(cfg: DynamicIslandConfig) {
    if (!this.win || this.win.isDestroyed()) return;
    const { x, y } = this.computeOrigin(cfg);
    this.win.setPosition(x, y, false);
  }

  public applyConfig(cfg: DynamicIslandConfig) {
    if (!this.win || this.win.isDestroyed()) return;
    this.positionWindow(cfg);
    if (cfg.enabled) {
      this.win.showInactive();
      this.win.setAlwaysOnTop(true, "screen-saver");
    } else {
      this.win.hide();
    }
  }

  /** Legacy request from the page; the hover watcher decides, this only nudges it. */
  public setIgnoreMouse(ignore: boolean) {
    if (!ignore) this.applyIgnore(false);
    else if (!this.cursorInside && !this.hold) this.applyIgnore(true);
  }

  /** Pill bounds in window CSS pixels, reported by the page whenever the pill resizes. */
  public setPillRect(rect: PillRect | null) {
    if (
      rect &&
      [rect.x, rect.y, rect.width, rect.height].every((n) => Number.isFinite(n)) &&
      rect.width > 0 &&
      rect.height > 0
    ) {
      this.pillRect = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    } else {
      this.pillRect = null;
    }
  }

  /** While the seek bar is being dragged the window must keep the mouse even outside the pill. */
  public setHold(hold: boolean) {
    this.hold = Boolean(hold);
    if (this.hold) this.applyIgnore(false);
  }

  private applyIgnore(ignore: boolean) {
    if (!this.win || this.win.isDestroyed() || this.ignoring === ignore) return;
    this.ignoring = ignore;
    if (ignore) this.win.setIgnoreMouseEvents(true, { forward: true });
    else this.win.setIgnoreMouseEvents(false);
  }

  private startHoverWatch() {
    if (this.hoverTimer) return;
    this.hoverTimer = setInterval(() => {
      const win = this.win;
      if (!win || win.isDestroyed() || !win.isVisible()) {
        if (this.cursorInside) {
          this.cursorInside = false;
          this.applyIgnore(true);
        }
        return;
      }
      let inside = false;
      const r = this.pillRect;
      if (r) {
        const pt = screen.getCursorScreenPoint();
        const b = win.getBounds();
        const x = pt.x - b.x;
        const y = pt.y - b.y;
        const pad = 2;
        inside = x >= r.x - pad && x <= r.x + r.width + pad && y >= r.y - pad && y <= r.y + r.height + pad;
      }
      if (inside !== this.cursorInside) {
        this.cursorInside = inside;
        if (!win.webContents.isDestroyed()) win.webContents.send("island-pointer", inside);
      }
      this.applyIgnore(!inside && !this.hold);
    }, HOVER_POLL_MS);
  }

  public toggle(): boolean {
    if (!this.win || this.win.isDestroyed()) return false;
    if (this.win.isVisible()) {
      this.win.hide();
      return false;
    }
    this.win.showInactive();
    this.win.setAlwaysOnTop(true, "screen-saver");
    return true;
  }

  public send(channel: string, payload: unknown) {
    if (!this.win || this.win.isDestroyed()) return;
    // A hidden island doesn't need 2 progress ticks/sec (React re-render + IPC serialization each).
    // Full "playback-state" events still flow, and the first tick after showing resyncs the track.
    if (channel === "playback-tick" && !this.win.isVisible()) return;
    this.win.webContents.send(channel, payload);
  }

  public destroy() {
    this.isQuitting = true;
    if (this.hoverTimer) clearInterval(this.hoverTimer);
    this.hoverTimer = null;
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
  }
}
