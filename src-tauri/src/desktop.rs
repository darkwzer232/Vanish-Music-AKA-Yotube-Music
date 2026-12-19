//! Desktop-only parts (Windows): global hotkeys, the tray icon and "close to tray".
//! Ported from electron/main.ts (registerHotkeys, setupTray, rebuildTrayMenu).
//! Media keys need nothing here: they reach the YouTube Music page's media session and come
//! back through the player's poll (see ytm::Action::Media).

use serde::Deserialize;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const TRAY_ID: &str = "main";

/// settings.hotkeys (src/types/music.ts HotkeysConfig).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Hotkeys {
    play_pause: String,
    next_track: String,
    prev_track: String,
    toggle_island: String,
    volume_up: String,
    volume_down: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopOptions {
    #[serde(default)]
    hotkeys: Hotkeys,
    #[serde(default = "yes")]
    minimize_to_tray: bool,
    #[serde(default)]
    language: String,
    #[serde(default)]
    discord_rpc: bool,
    #[serde(default)]
    discord_client_id: String,
}

fn yes() -> bool {
    true
}

#[derive(Default)]
struct Inner {
    minimize_to_tray: bool,
    language: String,
    quitting: bool,
}

#[derive(Default)]
pub struct Desktop(Mutex<Inner>);

impl Desktop {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Electron accelerators ("Ctrl+Alt+Right") as the plugin's shortcut; None if empty or invalid.
pub fn parse_accelerator(raw: &str) -> Option<Shortcut> {
    let acc = raw.trim();
    if acc.is_empty() {
        return None;
    }
    let acc = acc
        .split('+')
        .map(|part| match part.trim().to_ascii_lowercase().as_str() {
            "commandorcontrol" | "cmdorctrl" | "control" => "ctrl".to_string(),
            "right" => "ArrowRight".to_string(),
            "left" => "ArrowLeft".to_string(),
            "up" => "ArrowUp".to_string(),
            "down" => "ArrowDown".to_string(),
            other => other.to_string(),
        })
        .collect::<Vec<_>>()
        .join("+");
    acc.parse::<Shortcut>().ok()
}

fn register_hotkeys(app: &AppHandle, keys: &Hotkeys) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let map = [
        (&keys.play_pause, "play_pause"),
        (&keys.next_track, "next_track"),
        (&keys.prev_track, "prev_track"),
        (&keys.toggle_island, "toggle_island"),
        (&keys.volume_up, "volume_up"),
        (&keys.volume_down, "volume_down"),
    ];
    for (raw, action) in map {
        let Some(shortcut) = parse_accelerator(raw) else { continue };
        // Taken by another program (or listed twice): skip it, like Electron did.
        let _ = gs.on_shortcut(shortcut, move |app, _, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            if action == "toggle_island" {
                // The main window's bridge toggles and saves settings.island.enabled.
                let _ = app.emit_to("main", "island-toggle-request", ());
            } else {
                let _ = app.emit_to("main", "hotkey-action", action);
            }
        });
    }
}

fn tray_menu(app: &AppHandle, en: bool) -> tauri::Result<Menu<Wry>> {
    let t = |ru: &str, en_text: &str| if en { en_text.to_string() } else { ru.to_string() };
    Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "open", t("Открыть Vanish Sound", "Open Vanish Sound"), true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "play_pause", t("Воспроизвести / Пауза", "Play / Pause"), true, None::<&str>)?,
            &MenuItem::with_id(app, "prev", t("Предыдущий трек", "Previous Track"), true, None::<&str>)?,
            &MenuItem::with_id(app, "next", t("Следующий трек", "Next Track"), true, None::<&str>)?,
            &MenuItem::with_id(
                app,
                "island",
                t("Показать / Скрыть Dynamic Island", "Toggle Dynamic Island"),
                true,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", t("Выход", "Quit"), true, None::<&str>)?,
        ],
    )
}

pub fn quit(app: &AppHandle) {
    app.state::<Desktop>().lock().quitting = true;
    app.exit(0);
}

/// Tray icon: left click opens the window, the menu controls playback.
pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Vanish Sound")
        .menu(&tray_menu(app, false)?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "play_pause" | "prev" | "next" => {
                let _ = app.emit_to("main", "tray-action", event.id().as_ref());
            }
            "island" => {
                let _ = app.emit_to("main", "island-toggle-request", ());
            }
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// Closing the main window: hide to the tray when the setting is on, unless quitting.
pub fn hide_on_close(app: &AppHandle) -> bool {
    let s = app.state::<Desktop>();
    let s = s.lock();
    s.minimize_to_tray && !s.quitting
}

/// Hotkeys, tray language, "close to tray" and Discord status from settings; called at start and on save.
#[tauri::command]
pub fn desktop_apply(app: AppHandle, desktop: State<'_, Desktop>, options: DesktopOptions) {
    register_hotkeys(&app, &options.hotkeys);
    crate::discord::configure(&app, options.discord_rpc, &options.discord_client_id);
    let en = options.language == "en";
    let mut s = desktop.lock();
    s.minimize_to_tray = options.minimize_to_tray;
    if s.language != options.language {
        s.language = options.language.clone();
        if let (Some(tray), Ok(menu)) = (app.tray_by_id(TRAY_ID), tray_menu(&app, en)) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn electron_accelerators_parse() {
        for acc in [
            "Ctrl+Alt+Space",
            "Ctrl+Alt+Right",
            "Ctrl+Alt+Left",
            "Ctrl+Alt+I",
            "Ctrl+Alt+Up",
            "Ctrl+Alt+Down",
            "CommandOrControl+Shift+P",
        ] {
            assert!(parse_accelerator(acc).is_some(), "{acc}");
        }
        assert_eq!(parse_accelerator("Ctrl+Alt+Right"), parse_accelerator("ctrl+alt+ArrowRight"));
        assert!(parse_accelerator("").is_none());
        assert!(parse_accelerator("   ").is_none());
        assert!(parse_accelerator("Ctrl+Alt+NotAKey").is_none());
    }
}
