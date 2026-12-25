// App commands need a permission (capabilities/default.json grants them to the main window),
// so no other window, such as the YouTube Music player page, can call them.
const COMMANDS: &[&str] = &[
    "store_get",
    "store_set",
    "player_init",
    "player_view",
    "player_report",
    "player_state",
    "player_play_track",
    "player_toggle",
    "player_seek",
    "player_levels",
    "game_running",
    "player_set_volume",
    "player_set_muted",
    "player_set_rate",
    "player_set_eq",
    "player_set_options",
    "player_sync_meta",
    "player_open_login",
    "player_logout",
    "yt_home",
    "yt_search",
    "yt_collection",
    "yt_radio",
    "yt_explicit",
    "yt_original",
    "yt_synced_playlists",
    "yt_account",
    "lyrics_fetch",
    "island_apply",
    "island_toggle",
    "island_set_rect",
    "island_set_hold",
    "island_set_ignore",
    "island_action",
    "desktop_apply",
    "discord_status",
    "discord_reconnect",
    "check_updates",
    "update_install",
    "social_notify",
    "system_bars",
    "sync_status",
    "sync_sign_in",
    "sync_sign_out",
    "sync_now",
    "sync_ready",
    "social_session",
    "social_token",
    "handoff_send",
    "handoff_receive",
    "import_account_status",
    "import_spotify_redirect_uri",
    "import_connect",
    "import_disconnect",
    "import_load_link",
    "import_load_account",
    "import_load_text",
    "import_match",
    "import_cancel",

];

fn main() {
    // Android 15+ phones (Pixel 9/10…) use 16 KB memory pages: align the native library for
    // them, or Android warns on every start. Here, not in .cargo/config: the Tauri CLI sets
    // RUSTFLAGS for Android builds, which replaces config rustflags.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        println!("cargo:rustc-link-arg=-Wl,-z,max-page-size=16384");
    }
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}