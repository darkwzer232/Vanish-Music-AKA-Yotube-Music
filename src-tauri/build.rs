// App commands need a permission (capabilities/default.json grants them to the main window),
// so no other window, such as the YouTube Music player page, can call them.
const COMMANDS: &[&str] = &[
    "store_get",
    "store_set",
    "player_init",
    "player_state",
    "player_play_track",
    "player_toggle",
    "player_seek",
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
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}