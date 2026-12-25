//! The UI owns one visible YouTube embed. Rust orders commands from the UI, Windows
//! media keys and the Island, and publishes confirmed playback to sync and the queue.
pub mod host;

use host::Page;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, Url};
const HOME: &str = "https://music.youtube.com/";
#[cfg(desktop)]
const LOGIN_URL: &str = "https://accounts.google.com/ServiceLogin?ltmpl=music&service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26next%3Dhttps%253A%252F%252Fmusic.youtube.com%252F";

/// The UI's PlaybackState (src/types/music.ts).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playback {
    track: Option<Value>,
    is_playing: bool,
    is_buffering: bool,
    current_time: f64,
    duration: f64,
    volume: u8,
    muted: bool,
    shuffle: bool,
    repeat_mode: String,
    playback_rate: f64,
    accent_rgb: Value,
    current_lyric: Value,
    logged_in: bool,
    account_name: Option<String>,
    account_avatar: Option<String>,
    ytm_ready: bool,
    memory_saver_active: bool,
    ad_blocked_count: u64,
    is_favorite: bool,
    spectrum: Vec<f64>,
    toast_text: Option<String>,
    toast_seq: u64,
}

impl Default for Playback {
    fn default() -> Self {
        Self {
            track: None,
            is_playing: false,
            is_buffering: false,
            current_time: 0.0,
            duration: 0.0,
            volume: 75,
            muted: false,
            shuffle: false,
            repeat_mode: "off".into(),
            playback_rate: 1.0,
            accent_rgb: json!([255, 138, 76]),
            current_lyric: Value::Null,
            logged_in: false,
            account_name: None,
            account_avatar: None,
            ytm_ready: false,
            memory_saver_active: false,
            ad_blocked_count: 0,
            is_favorite: false,
            spectrum: vec![0.0; 5],
            toast_text: None,
            toast_seq: 0,
        }
    }
}

#[derive(Default)]
struct Inner {
    pb: Playback,
    video_id: String,
    started: bool,
    active: bool,
    revision: u64,
    session: u64,
    seek_id: u64,
    ended: bool,
    logging_in: bool,
}

#[derive(Default)]
pub struct Player(Mutex<Inner>);

impl Player {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn window(app: &AppHandle) -> Option<Page> {
    host::page(app)
}

/// Playback state goes to the main window and the Dynamic Island.
fn emit_state(app: &AppHandle, pb: &Playback) {
    let _ = app.emit_to("main", "playback-state", pb);
    let _ = app.emit_to(crate::island::LABEL, "playback-state", pb);
    tell_listeners(app, pb);
}

/// Discord status and device sync follow the player (both throttle themselves).
fn tell_listeners(app: &AppHandle, pb: &Playback) {
    crate::sync::on_playback(app, pb.track.as_ref(), pb.is_playing, pb.current_time);
    if let Some(t) = &pb.track {
        let s = |k: &str| t.get(k).and_then(Value::as_str).unwrap_or_default();
        host::now_playing(
            app,
            host::NowPlaying {
                title: s("title"),
                artist: s("artist"),
                art: s("thumbnail"),
                playing: pb.is_playing,
                position: pb.current_time,
                duration: pb.duration,
            },
        );
    }
    #[cfg(desktop)]
    crate::discord::on_playback(app, pb.track.as_ref(), pb.is_playing, pb.current_time, pb.duration);
    #[cfg(not(desktop))]
    let _ = (app, pb);
}

fn emit_tick(app: &AppHandle, pb: &Playback) {
    let tick = json!({
            "track": pb.track,
            "currentTime": pb.current_time,
            "duration": pb.duration,
            "isPlaying": pb.is_playing,
            "isBuffering": pb.is_buffering,
            "spectrum": pb.spectrum,
    });
    let _ = app.emit_to("main", "playback-tick", &tick);
    // A hidden island does not need two ticks a second; its first tick after showing resyncs.
    if crate::island::is_visible(app) {
        let _ = app.emit_to(crate::island::LABEL, "playback-tick", &tick);
    }
    tell_listeners(app, pb);
}


// An event for the visible frame is separate from the public playback-state event.
// In particular an old iframe cannot end, pause or seek a newer session.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    revision: u64,
    session: u64,
    seek_id: u64,
    video_id: String,
    active: bool,
    play: bool,
    position: f64,
    volume: u8,
    muted: bool,
    rate: f64,
}

fn time(value: f64) -> f64 {
    if value.is_finite() { value.max(0.0) } else { 0.0 }
}

fn volume(value: f64) -> u8 {
    if value.is_finite() { value.round().clamp(0.0, 100.0) as u8 } else { 75 }
}

fn rate(value: f64) -> f64 {
    if value.is_finite() { value.clamp(0.5, 2.0) } else { 1.0 }
}

fn valid_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

impl Inner {
    fn view(&self) -> View {
        View {
            revision: self.revision,
            session: self.session,
            seek_id: self.seek_id,
            video_id: self.video_id.clone(),
            active: self.active,
            play: self.pb.is_playing,
            position: self.pb.current_time,
            volume: self.pb.volume,
            muted: self.pb.muted,
            rate: self.pb.playback_rate,
        }
    }

    fn set_play(&mut self, play: bool) {
        let play = play && self.pb.track.is_some() && valid_id(&self.video_id);
        if play && (!self.active || (self.ended && status != "closed")) {
            if self.ended {
                self.pb.current_time = 0.0;
                self.ended = false;
            }
            self.session += 1;
            self.active = true;
        }
        self.pb.is_playing = play;
        self.pb.is_buffering = play;
    }

    fn seek(&mut self, seconds: f64) {
        self.seek_id += 1;
        self.ended = false;
        self.pb.current_time = time(seconds);
        if self.pb.duration > 0.0 {
            self.pb.current_time = self.pb.current_time.min(self.pb.duration);
        }
    }

    fn report(&mut self, revision: u64, status: &str, position: Option<f64>, duration: Option<f64>) -> bool {
        if self.revision != revision || !self.active || self.ended {
            return false;
        }
        match status {
            "playing" => { self.pb.is_playing = true; self.pb.is_buffering = false; }
            "paused" => self.set_play(false),
            "buffering" => self.pb.is_buffering = true,
            "progress" => {}
            "closed" => { self.active = false; self.set_play(false); }
            "ended" => { self.ended = true; self.set_play(false); }
            _ => return false,
        }
        if let Some(d) = duration.filter(|d| d.is_finite() && *d > 0.0) {
            self.pb.duration = d;
        }
        if let Some(t) = position.filter(|t| t.is_finite() && *t >= 0.0) {
            self.pb.current_time = if self.pb.duration > 0.0 { t.min(self.pb.duration) } else { t };
        }
        true
    }
}

fn dispatch(app: &AppHandle, mut s: std::sync::MutexGuard<'_, Inner>) {
    s.revision += 1;
    let (view, pb) = (s.view(), s.pb.clone());
    drop(s);
    let _ = app.emit_to("main", "player-view", view);
    emit_state(app, &pb);
    emit_tick(app, &pb);
}

#[tauri::command]
pub fn player_view(player: State<'_, Player>) -> View {
    player.lock().view()
}

#[tauri::command]
pub fn player_report(
    app: AppHandle, player: State<'_, Player>, revision: u64, status: String,
    position: Option<f64>, duration: Option<f64>,
) {
    let mut s = player.lock();
    let before = (s.pb.is_playing, s.pb.is_buffering, s.pb.duration);
    if !s.report(revision, &status, position, duration) {
        return;
    }
    let pb = s.pb.clone();
    drop(s);
    if before != (pb.is_playing, pb.is_buffering, pb.duration) || matches!(status.as_str(), "ended" | "closed") {
        emit_state(&app, &pb);
    }
    emit_tick(&app, &pb);
    if status == "ended" {
        let _ = app.emit_to("main", "track-ended", pb.track.as_ref().and_then(|t| t.get("id")).cloned());
    }
}

/// The UI owns the queue.
fn media_key(app: &AppHandle, m: &str, is_playing: bool) {
    let act = match m {
        "play" if !is_playing => Some("play_pause"),
        "pause" if is_playing => Some("play_pause"),
        "next_track" => Some("next_track"),
        "prev_track" => Some("prev_track"),
        _ => None,
    };
    if let Some(act) = act {
        let _ = app.emit_to("main", "hotkey-action", act);
    }
}


pub(crate) fn on_media(app: &AppHandle, m: &str) {
    let player = app.state::<Player>();
    if m == "play" || m == "pause" || m.starts_with("seek:") {
        // The UI may be looking up the next song: then this is meant for that one.
        let _ = app.emit_to("main", "media-button", m);
    }
    if let Some(sec) = m.strip_prefix("seek:").and_then(|v| v.parse::<f64>().ok()) {
        seek_to(app, &player, sec);
        return;
    }
    if let Some(action) = m.strip_prefix("social:") {
        crate::notify::on_action(app, action);
        return;
    }
    if let Some(error) = m.strip_prefix("update:") {
        let _ = app.emit_to("main", "update-error", error);
        return;
    }
    match m {
        "play" | "pause" => {
            let want = m == "play";
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let player = app.state::<Player>();
                let _ = player_toggle(app.clone(), player, Some(want)).await;
            });
        }
        _ => {
            let is_playing = player.lock().pb.is_playing;
            media_key(app, m, is_playing);
        }
    }
}

// ───────────── sign-in ─────────────

/// music.youtube.com cookies of the player profile, for signed-in catalogue requests.
/// Call off the main thread (cookie reads block it on Windows).
pub fn music_cookies(app: &AppHandle) -> Vec<(String, String)> {
    let Some(w) = window(app) else { return Vec::new() };
    w.cookies(Url::parse(HOME).expect("static url"))
}

/// Windows: the player profile's YouTube cookies, for the sign-in handoff to the phone.
/// Call off the main thread.
pub fn export_cookies(app: &AppHandle) -> Vec<crate::handoff::Cookie> {
    #[cfg(desktop)]
    if let Some(w) = window(app) {
        return w.full_cookies(Url::parse(HOME).expect("static url"));
    }
    let _ = app;
    Vec::new()
}

/// Android: sign in with the computer's cookies (see handoff.rs), then reload the player.
#[cfg(mobile)]
pub async fn import_cookies(app: &AppHandle, cookies: Vec<crate::handoff::Cookie>) -> Result<(), String> {
    let w = window(app).ok_or("player window missing")?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    // Skip expired cookies (expires 0 = session cookie).
    let lines: Vec<(String, String)> =
        cookies.iter().filter(|c| c.expires == 0 || c.expires > now).map(|c| cookie_line(c, now)).collect();
    tauri::async_runtime::spawn_blocking(move || w.set_cookies(lines)).await.map_err(|e| e.to_string())??;
    // Refresh catalogue state after the handoff.
    app.state::<Player>().lock().logging_in = true;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || finish_login(&handle)).await.map_err(|e| e.to_string())?;
    if app.state::<Player>().lock().pb.logged_in {
        Ok(())
    } else {
        Err("Google не принял перенесённый вход".into())
    }
}

#[cfg(desktop)]
pub async fn import_cookies(_app: &AppHandle, _cookies: Vec<crate::handoff::Cookie>) -> Result<(), String> {
    Err("Только для телефона".into())
}

/// (page URL, Set-Cookie line) for Android's cookie store.
#[cfg_attr(desktop, allow(dead_code))]
fn cookie_line(c: &crate::handoff::Cookie, now: i64) -> (String, String) {
    let host = c.domain.trim_start_matches('.');
    let host = if host.is_empty() { "music.youtube.com" } else { host };
    let mut line = format!("{}={}", c.name, c.value);
    if !c.name.starts_with("__Host-") && !c.domain.is_empty() {
        line.push_str(&format!("; Domain={host}"));
    }
    let path = if c.name.starts_with("__Host-") || c.path.is_empty() { "/" } else { c.path.as_str() };
    line.push_str(&format!("; Path={path}"));
    if c.secure || c.name.starts_with("__Secure-") || c.name.starts_with("__Host-") {
        line.push_str("; Secure");
    }
    if c.http_only {
        line.push_str("; HttpOnly");
    }
    if c.expires > now {
        line.push_str(&format!("; Max-Age={}", c.expires - now));
    }
    (format!("https://{host}/"), line)
}

/// Account name and avatar, once read from YouTube Music: show them in the UI.
pub fn set_account(app: &AppHandle, name: Option<String>, avatar: Option<String>) {
    let player = app.state::<Player>();
    let mut s = player.lock();
    if s.pb.account_name == name && s.pb.account_avatar == avatar {
        return;
    }
    s.pb.account_name = name.clone();
    s.pb.account_avatar = avatar.clone();
    let pb = s.pb.clone();
    drop(s);
    let _ = app.emit_to("main", "auth-changed", json!({ "loggedIn": pb.logged_in, "accountName": name, "accountAvatar": avatar }));
    emit_state(app, &pb);
}

fn refresh_account(app: &AppHandle) {
    let app = app.clone();
    let language = if app.state::<Player>().lock().english { "en" } else { "ru" }.to_owned();
    tauri::async_runtime::spawn(async move {
        let _ = crate::innertube::yt_account(app, language).await;
    });
}

fn has_auth_cookies(app: &AppHandle) -> bool {
    let Some(w) = window(app) else { return false };
    let url = Url::parse(HOME).expect("static url");
    w.cookies(url).iter().any(|(name, _)| name == "SAPISID" || name == "__Secure-3PAPISID")
}

/// Called off the main thread (cookie reads must not block it on Windows).
fn finish_login(app: &AppHandle) {
    crate::innertube::forget_cookies();
    let logged_in = has_auth_cookies(app);
    let player = app.state::<Player>();
    let mut s = player.lock();
    let was_logging_in = std::mem::replace(&mut s.logging_in, false);
    let changed = s.pb.logged_in != logged_in;
    s.pb.logged_in = logged_in;
    let pb = s.pb.clone();
    drop(s);
    if changed || was_logging_in {
        let _ = app.emit_to("main", "auth-changed", json!({ "loggedIn": logged_in, "accountName": null }));
        emit_state(app, &pb);
    }
    if logged_in {
        refresh_account(app);
    }
}

// ───────────── commands ─────────────


/// Restore the last selection without loading any remote player.
#[tauri::command]
pub async fn player_init(
    app: AppHandle,
    player: State<'_, Player>,
    track: Option<Value>,
    video_id: Option<String>,
    position_sec: f64,
    volume: f64,
    rate: f64,
    normalize: bool,
    equalizer: Value,
    language: String,
) -> Result<Playback, String> {
    let _ = (normalize, equalizer, language);
    let logged_in = has_auth_cookies(&app);
    let mut s = player.lock();
    if s.started {
        return Ok(s.pb.clone());
    }
    s.started = true;
    s.video_id = video_id.or_else(|| track.as_ref()?.get("id")?.as_str().map(str::to_owned)).unwrap_or_default();
    s.pb.duration = track.as_ref().and_then(|t| t.get("durationSec")).and_then(Value::as_f64).unwrap_or(0.0);
    s.pb.track = track;
    s.pb.current_time = time(position_sec);
    s.pb.volume = self::volume(volume);
    s.pb.muted = s.pb.volume == 0;
    s.pb.playback_rate = self::rate(rate);
    s.pb.logged_in = logged_in;
    s.pb.ytm_ready = true;
    let pb = s.pb.clone();
    drop(s);
    if logged_in {
        refresh_account(&app);
    }
    Ok(pb)
}

#[tauri::command]
pub fn player_state(player: State<'_, Player>) -> Playback {
    player.lock().pb.clone()
}

#[tauri::command]
pub async fn player_play_track(
    app: AppHandle,
    player: State<'_, Player>,
    track: Value,
    // The uncensored version to play instead; the track stays the one in the library.
    video_id: Option<String>,
    start_sec: f64,
    autoplay: bool,
    is_favorite: bool,
) -> Result<(), String> {
    let id = match video_id {
        Some(v) => v,
        None => track.get("id").and_then(Value::as_str).ok_or("track without id")?.to_owned(),
    };
    if !valid_id(&id) { return Err("Invalid YouTube video ID".into()); }
    let mut s = player.lock();
    s.video_id = id;
    s.active = false;
    s.ended = false;
    s.pb.toast_text = Some(format!("{} - {}", track["title"].as_str().unwrap_or(""), track["artist"].as_str().unwrap_or("")));
    s.pb.toast_seq += 1;
    s.pb.duration = track["durationSec"].as_f64().unwrap_or(0.0);
    s.pb.track = Some(track);
    s.pb.current_time = time(start_sec);
    s.pb.is_favorite = is_favorite;
    s.pb.current_lyric = Value::Null;
    s.set_play(autoplay);
    dispatch(&app, s);
    Ok(())
}

#[tauri::command]
pub async fn player_toggle(app: AppHandle, player: State<'_, Player>, want_playing: Option<bool>) -> Result<(), String> {
    let mut s = player.lock();
    let next = want_playing.unwrap_or(!s.pb.is_playing);
    s.set_play(next);
    dispatch(&app, s);
    Ok(())
}

#[tauri::command]
pub async fn player_seek(app: AppHandle, player: State<'_, Player>, seconds: f64) -> Result<(), String> {
    seek_to(&app, &player, seconds);
    Ok(())
}

fn seek_to(app: &AppHandle, player: &Player, seconds: f64) {
    let mut s = player.lock();
    s.seek(seconds);
    dispatch(app, s);
}

// IFrame playback exposes controls and progress, but never raw audio samples.
#[tauri::command]
pub fn player_levels() -> Option<Vec<u8>> { None }

#[tauri::command]
pub fn player_set_volume(app: AppHandle, player: State<'_, Player>, volume: f64) -> Result<(), String> {
    let mut s = player.lock();
    s.pb.volume = self::volume(volume);
    s.pb.muted = s.pb.volume == 0;
    dispatch(&app, s);
    Ok(())
}

#[tauri::command]
pub fn player_set_muted(app: AppHandle, player: State<'_, Player>, muted: bool) -> Result<(), String> {
    let mut s = player.lock();
    s.pb.muted = muted;
    dispatch(&app, s);
    Ok(())
}

#[tauri::command]
pub fn player_set_rate(app: AppHandle, player: State<'_, Player>, rate: f64) -> Result<(), String> {
    let mut s = player.lock();
    s.pb.playback_rate = self::rate(rate);
    dispatch(&app, s);
    Ok(())
}

// Keep the shared settings bridge compatible when applying a synced profile.
#[tauri::command]
pub fn player_set_eq(equalizer: Value) { let _ = equalizer; }

#[tauri::command]
pub fn player_set_options(normalize: bool, language: String) { let _ = (normalize, language); }

/// UI-owned fields shown by other windows: accent colour, lyric line, shuffle, repeat, favourite.
#[tauri::command]
pub fn player_sync_meta(app: AppHandle, player: State<'_, Player>, meta: Value) {
    let mut s = player.lock();
    if let Some(v) = meta.get("accentRgb").filter(|v| v.is_array()) {
        s.pb.accent_rgb = v.clone();
    }
    if let Some(v) = meta.get("currentLyric") {
        s.pb.current_lyric = v.clone();
    }
    if let Some(v) = meta.get("shuffle").and_then(Value::as_bool) {
        s.pb.shuffle = v;
    }
    if let Some(v) = meta.get("repeatMode").and_then(Value::as_str) {
        s.pb.repeat_mode = v.to_owned();
    }
    if let Some(v) = meta.get("isFavorite").and_then(Value::as_bool) {
        s.pb.is_favorite = v;
    }
    let pb = s.pb.clone();
    drop(s);
    emit_state(&app, &pb);
}

#[tauri::command]
pub async fn player_open_login(app: AppHandle, player: State<'_, Player>) -> Result<(), String> {
    #[cfg(mobile)]
    {
        let _ = (app, player);
        Err("Google sign-in is not available on phones".into())
    }
    #[cfg(desktop)]
    {
        host::login(&app, Url::parse(LOGIN_URL).expect("static url")).map_err(|e| e.to_string())?;
        player.lock().logging_in = true;
        Ok(())
    }
}

#[tauri::command]
pub async fn player_logout(app: AppHandle, player: State<'_, Player>) -> Result<Playback, String> {
    if let Some(w) = window(&app) {
        w.clear_data()?;
    }
    crate::innertube::forget_cookies();
    let mut s = player.lock();
    s.pb.logged_in = false;
    s.pb.account_name = None;
    s.pb.account_avatar = None;
    s.active = false;
    s.set_play(false);
    let pb = s.pb.clone();
    dispatch(&app, s);
    let _ = app.emit_to("main", "auth-changed", json!({ "loggedIn": false, "accountName": null }));
    Ok(pb)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn active() -> Inner {
        let mut s = Inner { video_id: "abc_def-123".into(), revision: 3, ..Default::default() };
        s.pb.track = Some(json!({"id": "abc_def-123"}));
        s.set_play(true);
        s
    }

    #[test]
    fn zero_volume_is_silent_after_restart() {
        assert_eq!(volume(0.0), 0);
        assert_eq!(volume(140.0), 100);
        assert_eq!(volume(f64::NAN), 75);
    }

    #[test]
    fn invalid_or_empty_selection_cannot_start() {
        let mut s = Inner::default();
        s.set_play(true);
        assert!(!s.active && !s.pb.is_playing);
        assert!(!valid_id("x?autoplay=1"));
        assert!(!valid_id("12345/78901"));
        assert!(valid_id("abc_def-123"));
    }

    #[test]
    fn old_player_cannot_change_position_or_end_new_track() {
        let mut s = active();
        s.seek(85.0);
        assert!(!s.report(2, "ended", Some(120.0), Some(120.0)));
        assert_eq!(s.pb.current_time, 85.0);
        assert!(s.pb.is_playing);
        assert!(s.report(3, "playing", Some(87.0), Some(230.0)));
        assert!(!s.pb.is_buffering);
        assert_eq!(s.pb.current_time, 87.0);
    }

    #[test]
    fn closing_pauses_and_reopening_resumes_at_saved_position() {
        let mut s = active();
        let initial = s.session;
        assert!(s.report(3, "closed", Some(42.0), None));
        assert!(!s.active && !s.pb.is_playing);
        assert!(!s.report(3, "playing", None, None));
        s.set_play(true);
        assert!(s.session > initial);
        assert_eq!(s.pb.current_time, 42.0);
    }

    #[test]
    fn queue_end_fires_once_and_replay_starts_from_zero() {
        let mut s = active();
        assert!(s.report(3, "ended", Some(150.0), Some(150.0)));
        assert!(!s.report(3, "ended", None, None));
        s.set_play(true);
        assert_eq!(s.pb.current_time, 0.0);
        assert!(!s.ended);
        s.seek(250.0);
        assert_eq!(s.pb.current_time, 150.0);
    }
}
