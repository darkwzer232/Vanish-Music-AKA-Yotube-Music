//! Vanish Sound on Tauri 2: Rust core shared by Windows and Android.
//! See docs/tauri-android-plan.md for the architecture and phases.

#[cfg(desktop)]
mod desktop;
#[cfg(desktop)]
mod discord;
mod handoff;
mod import;
mod innertube;
mod island;
mod loopback;
mod lyrics;
mod notify;
mod originals;
#[cfg(windows)]
mod smtc;
mod store;
mod sync;
mod updates;
mod ytm;

use store::Store;
use tauri::Manager;
#[cfg(desktop)]
use tauri::WindowEvent;

/// Whether a full-screen game is in front, so the interface can rest (game mode).
/// Windows tells that something fills the screen; a browser or a film player does not count.
#[tauri::command]
fn game_running() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_BUSY, QUNS_RUNNING_D3D_FULL_SCREEN};
        let mut state = 0;
        // SAFETY: the call only writes the state into the variable.
        let ok = unsafe { SHQueryUserNotificationState(&mut state) } >= 0;
        ok && (state == QUNS_BUSY || state == QUNS_RUNNING_D3D_FULL_SCREEN)
            && front_program().is_some_and(|exe| !shows_video(&exe))
    }
    #[cfg(not(windows))]
    false
}

/// File name of the program whose window is in front.
#[cfg(windows)]
fn front_program() -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let mut path = [0u16; 1024];
    let mut len = path.len() as u32;
    // SAFETY: plain queries; `len` is the buffer's size and the handle is closed once.
    let ok = unsafe {
        let mut pid = 0;
        GetWindowThreadProcessId(GetForegroundWindow(), &mut pid);
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len);
        CloseHandle(process);
        ok
    };
    (ok != 0).then(|| String::from_utf16_lossy(&path[..len as usize]).rsplit('\\').next().unwrap_or("").to_lowercase())
}

#[cfg(any(windows, test))]
fn shows_video(exe: &str) -> bool {
    const SHOW: [&str; 14] = [
        "chrome.exe", "msedge.exe", "firefox.exe", "opera.exe", "opera_gx.exe", "brave.exe", "browser.exe",
        "vivaldi.exe", "vlc.exe", "mpc-hc64.exe", "mpv.exe", "potplayermini64.exe", "discord.exe", "explorer.exe",
    ];
    SHOW.contains(&exe)
}

#[cfg(test)]
mod game_tests {
    #[test]
    fn a_film_in_the_browser_is_not_a_game() {
        assert!(super::shows_video("chrome.exe"));
        assert!(!super::shows_video("hollow_knight.exe"));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(all(windows, not(debug_assertions)))]
    smtc::set_app_id("com.vanishsound.app");
    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    // Android: the hidden YouTube Music view behind the app (ytm/host.rs).
    #[cfg(mobile)]
    let builder = builder.plugin(ytm::host::plugin()).plugin(tauri_plugin_deep_link::init());
    builder
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(Store::new(dir)?);
            app.manage(sync::Sync::start(app.handle()));
            app.manage(ytm::Player::default());
            app.manage(lyrics::Lyrics::default());
            app.manage(island::Island::default());
            app.manage(import::Import::default());
            #[cfg(mobile)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                app.deep_link().on_open_url(|event| {
                    for url in event.urls() {
                        sync::auth::on_deep_link(url);
                    }
                });
            }
            #[cfg(desktop)]
            {
                app.handle().plugin(tauri_plugin_global_shortcut::Builder::new().build())?;
                app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
                app.manage(desktop::Desktop::default());
                app.manage(discord::Discord::start(app.handle()));
                desktop::setup_tray(app.handle())?;
                #[cfg(windows)]
                if let Err(e) = smtc::setup(app.handle()) {
                    eprintln!("media controls: {e}");
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                // "Minimize to tray": closing the window hides it; the tray menu quits.
                #[cfg(desktop)]
                WindowEvent::CloseRequested { api, .. } if desktop::hide_on_close(window.app_handle()) => {
                    api.prevent_close();
                    let _ = window.hide();
                }
                // The hidden player window keeps running: quit with the main window.
                // Desktop only: Android destroys the Activity (and this window) while
                // background playback must go on.
                #[cfg(desktop)]
                WindowEvent::Destroyed => window.app_handle().exit(0),
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            store::store_get,
            store::store_set,
            ytm::player_init,
            ytm::player_state,
            ytm::player_play_track,
            ytm::player_toggle,
            ytm::player_seek,
            ytm::player_levels,
            game_running,
            ytm::player_set_volume,
            ytm::player_set_muted,
            ytm::player_set_rate,
            ytm::player_set_eq,
            ytm::player_set_options,
            ytm::player_sync_meta,
            ytm::player_open_login,
            ytm::player_logout,
            innertube::yt_home,
            innertube::yt_search,
            innertube::yt_collection,
            innertube::yt_radio,
            originals::yt_explicit,
            originals::yt_original,
            innertube::yt_synced_playlists,
            innertube::yt_account,
            lyrics::lyrics_fetch,
            island::island_apply,
            island::island_toggle,
            island::island_set_rect,
            island::island_set_hold,
            island::island_set_ignore,
            island::island_action,

            #[cfg(desktop)]
            desktop::desktop_apply,
            #[cfg(desktop)]
            discord::discord_status,
            #[cfg(desktop)]
            discord::discord_reconnect,
            updates::check_updates,
            updates::update_install,
            notify::social_notify,
            notify::system_bars,
            sync::sync_status,
            handoff::handoff_send,
            handoff::handoff_receive,
            sync::sync_sign_in,
            sync::sync_sign_out,
            sync::sync_now,
            sync::social_session,
            sync::social_token,
            sync::sync_ready,
            import::import_account_status,
            import::import_spotify_redirect_uri,
            import::import_connect,
            import::import_disconnect,
            import::import_load_link,
            import::import_load_account,
            import::import_load_text,
            import::import_match,
            import::import_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vanish Sound");
}