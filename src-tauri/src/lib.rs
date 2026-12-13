//! Vanish Sound on Tauri 2: Rust core shared by Windows and Android.
//! See docs/tauri-android-plan.md for the architecture and phases.

mod store;

use store::Store;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(Store::new(dir)?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![store::store_get, store::store_set])
        .run(tauri::generate_context!())
        .expect("error while running Vanish Sound");
}