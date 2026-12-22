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