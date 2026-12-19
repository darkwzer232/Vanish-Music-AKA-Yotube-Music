//! Dynamic Island: a small always-on-top transparent window (island.html) at the screen's top.
//! Ported from electron/island.ts. Click-through is decided here, not by the page: the cursor is
//! polled and compared with the pill's rectangle, so the window takes the mouse only over the pill.
//! On Android there is no island window; the commands stay so the UI needs no special case.
#![cfg_attr(mobile, allow(dead_code, unused_imports, unused_variables))]

use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

pub const LABEL: &str = "island";
const WIDTH: f64 = 460.0;
const HEIGHT: f64 = 212.0;
const HOVER_POLL: Duration = Duration::from_millis(90);
/// Hover watch pace while the island is hidden: nothing to hit-test, so poll rarely.
const HIDDEN_POLL: Duration = Duration::from_millis(500);

/// Island visibility, cached here so other threads never ask the window (a main-thread call
/// that deadlocks when the main thread waits for a lock they hold).
static VISIBLE: AtomicBool = AtomicBool::new(false);

/// Pill bounds in window CSS pixels, reported by the page whenever the pill resizes.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub struct PillRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// settings.island (src/types/music.ts DynamicIslandConfig): the fields the window needs.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandConfig {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    position: String,
    #[serde(default = "default_offset")]
    offset_y: f64,
}

fn default_offset() -> f64 {
    8.0
}

#[derive(Default)]
struct Inner {
    pill: Option<PillRect>,
    hold: bool,
    ignoring: bool,
    cursor_inside: bool,
    watching: bool,
    config: Option<IslandConfig>,
}

#[derive(Default)]
pub struct Island(Mutex<Inner>);

impl Island {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

/// Top-left corner in logical pixels for the configured position, on the primary monitor.
fn origin(app: &AppHandle, cfg: &IslandConfig) -> Option<(f64, f64)> {
    let m = app.primary_monitor().ok().flatten()?;
    let scale = m.scale_factor();
    let area = m.work_area();
    let (dx, dy) = (area.position.x as f64 / scale, area.position.y as f64 / scale);
    let (dw, dh) = (area.size.width as f64 / scale, area.size.height as f64 / scale);
    let offset = cfg.offset_y.clamp(0.0, 80.0);
    let center = dx + ((dw - WIDTH) / 2.0).round();
    Some(match cfg.position.as_str() {
        "top-left" => (dx + 20.0, dy + offset),
        "top-right" => (dx + dw - WIDTH - 20.0, dy + offset),
        "bottom-center" => (center, dy + dh - HEIGHT - offset),
        _ => (center, dy + offset),
    })
}

/// A floating overlay window is a desktop feature; phones have the media notification.
#[cfg(mobile)]
fn create(_app: &AppHandle, _cfg: &IslandConfig) -> tauri::Result<WebviewWindow> {
    Err(tauri::Error::WindowNotFound)
}

#[cfg(desktop)]
fn create(app: &AppHandle, cfg: &IslandConfig) -> tauri::Result<WebviewWindow> {
    if let Some(w) = window(app) {
        return Ok(w);
    }
    let (x, y) = origin(app, cfg).unwrap_or((0.0, 8.0));
    let w = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("island.html".into()))
        .title("")
        .position(x, y)
        .inner_size(WIDTH, HEIGHT)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .focusable(false)
        .focused(false)
        .visible(false)
        .build()?;
    let _ = w.set_ignore_cursor_events(true);
    let win = w.clone();
    w.on_window_event(move |e| {
        if let WindowEvent::CloseRequested { api, .. } = e {
            api.prevent_close();
            let _ = win.hide();
            VISIBLE.store(false, Ordering::Relaxed);
        }
    });
    let island = app.state::<Island>();
    let mut s = island.lock();
    s.ignoring = true;
    if !s.watching {
        s.watching = true;
        start_hover_watch(app.clone());
    }
    Ok(w)
}

fn apply_ignore(w: &WebviewWindow, s: &mut Inner, ignore: bool) {
    if s.ignoring != ignore {
        s.ignoring = ignore;
        #[cfg(desktop)]
        let _ = w.set_ignore_cursor_events(ignore);
    }
}

/// Whether a screen point (physical pixels) is over the pill, with a 2 px margin.
pub fn over_pill(pill: Option<PillRect>, cursor: (f64, f64), window_pos: (f64, f64), scale: f64) -> bool {
    let Some(r) = pill else { return false };
    let x = (cursor.0 - window_pos.0) / scale;
    let y = (cursor.1 - window_pos.1) / scale;
    let pad = 2.0;
    x >= r.x - pad && x <= r.x + r.width + pad && y >= r.y - pad && y <= r.y + r.height + pad
}

fn start_hover_watch(app: AppHandle) {
    std::thread::spawn(move || loop {
        let visible = VISIBLE.load(Ordering::Relaxed);
        std::thread::sleep(if visible { HOVER_POLL } else { HIDDEN_POLL });
        let Some(w) = window(&app) else { continue };
        let visible = VISIBLE.load(Ordering::Relaxed);
        let inside = visible
            && match (app.cursor_position(), w.outer_position(), w.scale_factor()) {
                (Ok(c), Ok(PhysicalPosition { x, y }), Ok(scale)) => {
                    over_pill(app.state::<Island>().lock().pill, (c.x, c.y), (x as f64, y as f64), scale)
                }
                _ => false,
            };
        let island = app.state::<Island>();
        let mut s = island.lock();
        if inside != s.cursor_inside {
            s.cursor_inside = inside;
            let _ = app.emit_to(LABEL, "island-pointer", inside);
        }
        let hold = s.hold;
        apply_ignore(&w, &mut s, !inside && !hold);
    });
}

pub fn is_visible(_app: &AppHandle) -> bool {
    VISIBLE.load(Ordering::Relaxed)
}

fn show(w: &WebviewWindow) {
    let _ = w.show();
    VISIBLE.store(true, Ordering::Relaxed);
    #[cfg(desktop)]
    let _ = w.set_always_on_top(true);
}

fn hide(w: &WebviewWindow) {
    let _ = w.hide();
    VISIBLE.store(false, Ordering::Relaxed);
}

// ───────────── commands ─────────────

/// Create, place and show or hide the island from settings.island.
#[tauri::command]
pub async fn island_apply(app: AppHandle, island: State<'_, Island>, config: IslandConfig) -> Result<(), String> {
    island.lock().config = Some(config.clone());
    // Disabled: hide an existing island, but do not create one (a window and a hover thread).
    if !config.enabled && window(&app).is_none() {
        return Ok(());
    }
    let w = create(&app, &config).map_err(|e| e.to_string())?;
    if let Some((x, y)) = origin(&app, &config) {
        let _ = w.set_position(tauri::LogicalPosition::new(x, y));
    }
    if config.enabled {
        show(&w);
    } else {
        hide(&w);
    }
    Ok(())
}

/// Show or hide; returns whether the island is now visible.
#[tauri::command]
pub async fn island_toggle(app: AppHandle, island: State<'_, Island>) -> Result<bool, String> {
    let cfg = island.lock().config.clone().unwrap_or(IslandConfig { enabled: true, position: String::new(), offset_y: 8.0 });
    let w = create(&app, &cfg).map_err(|e| e.to_string())?;
    if VISIBLE.load(Ordering::Relaxed) {
        hide(&w);
        return Ok(false);
    }
    show(&w);
    Ok(true)
}

#[tauri::command]
pub fn island_set_rect(island: State<'_, Island>, rect: Option<PillRect>) {
    island.lock().pill = rect.filter(|r| {
        [r.x, r.y, r.width, r.height].iter().all(|n| n.is_finite()) && r.width > 0.0 && r.height > 0.0
    });
}

/// While the seek bar is dragged the window keeps the mouse even outside the pill.
#[tauri::command]
pub fn island_set_hold(app: AppHandle, island: State<'_, Island>, hold: bool) {
    let mut s = island.lock();
    s.hold = hold;
    if let (true, Some(w)) = (hold, window(&app)) {
        apply_ignore(&w, &mut s, false);
    }
}

/// Legacy request from the page; the hover watcher decides, this only nudges it.
#[tauri::command]
pub fn island_set_ignore(app: AppHandle, island: State<'_, Island>, ignore: bool) {
    let Some(w) = window(&app) else { return };
    let mut s = island.lock();
    if !ignore {
        apply_ignore(&w, &mut s, false);
    } else if !s.cursor_inside && !s.hold {
        apply_ignore(&w, &mut s, true);
    }
}

/// Buttons on the island: handled by the main window's store (play, next, favourite…).
#[tauri::command]
pub fn island_action(app: AppHandle, action: String) {
    const KNOWN: [&str; 6] = ["show_main", "open_lyrics", "play_pause", "next", "prev", "toggle_favorite"];
    if !KNOWN.contains(&action.as_str()) {
        return;
    }
    if action == "show_main" || action == "open_lyrics" {
        if let Some(main) = app.get_webview_window("main") {
            #[cfg(desktop)]
            let _ = main.unminimize();
            let _ = main.show();
            let _ = main.set_focus();
        }
    }
    if action != "show_main" {
        let _ = app.emit_to("main", "island-command", action);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pill_hit_test_uses_css_pixels() {
        let pill = Some(PillRect { x: 130.0, y: 0.0, width: 200.0, height: 40.0 });
        // Window at (1000, 10) physical, 150 % scaling: pill spans x 1195..1495, y 10..70.
        assert!(over_pill(pill, (1200.0, 20.0), (1000.0, 10.0), 1.5));
        assert!(!over_pill(pill, (1100.0, 20.0), (1000.0, 10.0), 1.5));
        assert!(!over_pill(pill, (1200.0, 80.0), (1000.0, 10.0), 1.5));
        assert!(over_pill(pill, (1196.0, 72.0), (1000.0, 10.0), 1.5), "2 px margin");
        assert!(!over_pill(None, (1200.0, 20.0), (1000.0, 10.0), 1.5));
    }
}
