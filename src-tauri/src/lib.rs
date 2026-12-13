//! Vanish Sound on Tauri 2: Rust core shared by Windows and Android.
//! See docs/tauri-android-plan.md for the architecture and phases.

mod innertube;
mod island;
mod lyrics;
mod store;
mod ytm;

use store::Store;
use tauri::{Manager, WindowEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(Store::new(dir)?);
            app.manage(ytm::Player::default());
            app.manage(lyrics::Lyrics::default());
            app.manage(island::Island::default());
            Ok(())
        })
        // The hidden player window keeps running: quit with the main window.
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
                window.app_handle().exit(0);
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
            innertube::yt_synced_playlists,
            innertube::yt_account,
            lyrics::lyrics_fetch,
            island::island_apply,
            island::island_toggle,
            island::island_set_rect,
            island::island_set_hold,
            island::island_set_ignore,
            island::island_action,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Vanish Sound");
}