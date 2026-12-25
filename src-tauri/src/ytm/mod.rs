//! The player: YouTube Music's own web player in a hidden WebView (see host.rs: a window on
//! Windows, a view behind the app on Android), driven by agent.js. The page gets no access to
//! Tauri commands: Rust reads it with `eval_with_callback`, and the capability file grants
//! commands to the "main" window only.

pub mod control;
pub mod host;

use control::{Action, Controller, Snapshot};
use host::Page;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State, Url};

const AGENT: &str = include_str!("agent.js");
const HOME: &str = "https://music.youtube.com/";
const LOGIN_URL: &str = "https://accounts.google.com/ServiceLogin?ltmpl=music&service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26next%3Dhttps%253A%252F%252Fmusic.youtube.com%252F";
/// Own WebView2 profile, so these flags do not have to match the main window's.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling \
--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling \
--disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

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
            spectrum: vec![0.18, 0.34, 0.26, 0.44, 0.24],
            toast_text: None,
            toast_seq: 0,
        }
    }
}

#[derive(Default)]
struct Inner {
    ctl: Controller,
    pb: Playback,
    eq: Value,
    english: bool,
    started: bool,
    logging_in: bool,
}

#[derive(Default)]
pub struct Player(Mutex<Inner>);

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn watch_url(video_id: &str) -> Url {
    let mut u = Url::parse("https://music.youtube.com/watch").expect("static url");
    u.query_pairs_mut().append_pair("v", video_id);
    u
}

fn js_str(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
}

impl Player {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn window(app: &AppHandle) -> Option<Page> {
    host::page(app)
}

/// Run `window.__vanish.<call>` in the player page, if the agent is there.
fn agent(app: &AppHandle, call: &str) {
    if let Some(w) = window(app) {
        w.eval(format!("window.__vanish && window.__vanish.{call};"));
    }
}

fn on_music_page(w: &Page) -> Option<Url> {
    w.url().filter(|u| u.host_str() == Some("music.youtube.com"))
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

fn create_window(app: &AppHandle, warmup: Option<&str>) -> tauri::Result<()> {
    if window(app).is_some() {
        return Ok(());
    }
    let url = warmup.map(watch_url).unwrap_or_else(|| Url::parse(HOME).expect("static url"));
    let profile = app.path().app_local_data_dir()?.join("ytm-webview");
    #[allow(unused_mut)]
    let mut args = BROWSER_ARGS.to_string();
    // Debug builds only: VANISH_YTM_CDP_PORT=9333 opens DevTools protocol on the player page.
    #[cfg(debug_assertions)]
    if let Ok(port) = std::env::var("VANISH_YTM_CDP_PORT") {
        if port.parse::<u16>().is_ok() {
            args.push_str(&format!(" --remote-debugging-port={port}"));
        }
    }
    host::create(
        app,
        host::Spec {
            url,
            profile,
            browser_args: &args,
            script: AGENT,
            on_ready: on_page_ready,
            on_close: finish_login,
            on_media,
        },
    )
}

fn on_page_ready(app: &AppHandle, url: &Url) {
    if url.host_str() != Some("music.youtube.com") {
        return;
    }
    let player = app.state::<Player>();
    let mut s = player.lock();
    if !s.pb.ytm_ready {
        s.pb.ytm_ready = true;
        emit_state(app, &s.pb);
    }
    let eq = s.eq.to_string();
    let vid = url.query_pairs().find(|(k, _)| k == "v").map(|(_, v)| v.into_owned());
    if let Some(p) = s.ctl.pending.clone().filter(|p| vid.as_deref() == Some(p.video_id.as_str())) {
        let c = &s.ctl;
        let call = format!(
            "ensure({}, {}, {}, {}, {}, {}).then(() => window.__vanish.eq({eq}))",
            js_str(&p.video_id), p.start_sec, p.autoplay, c.volume, c.muted, c.rate
        );
        drop(s);
        agent(app, &call);
    }
}

/// The stream stopped arriving (network lost, expired link): load the track again.
fn reload_stream(app: &AppHandle, r: control::Reload) {
    let Some(w) = window(app) else { return };
    let url = watch_url(&r.track.video_id);
    // A sign-in page is open in the player window: leave it alone.
    if w.url().is_some_and(|u| u.scheme() == "https" && u.host_str() != Some("music.youtube.com")) {
        return;
    }
    if !app.state::<Player>().lock().ctl.wants(&r.track.video_id) {
        return;
    }
    if r.whole_page || !on_music_page(&w).is_some_and(|u| u.path() == "/watch") {
        let _ = w.navigate(url.clone());
        return;
    }
    let call = {
        let player = app.state::<Player>();
        let s = player.lock();
        let c = &s.ctl;
        if !c.wants(&r.track.video_id) {
            return;
        }
        format!(
            "window.__vanish ? window.__vanish.load({}, {}, true, {}, {}, {}) : 'navigate'",
            js_str(&r.track.video_id), r.track.start_sec, c.volume, c.muted, c.rate
        )
    };
    let handle = app.clone();
    w.eval_with_callback(call, move |res| {
        if res.trim_matches('"') != "loaded" && handle.state::<Player>().lock().ctl.wants(&r.track.video_id) {
            if let Some(w) = window(&handle) {
                let _ = w.navigate(url.clone());
            }
        }
    });
}

fn start_poll_loop(app: AppHandle) {
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::Arc;
    use std::time::Instant;
    // Poll often while playing (seek bar, spectrum), rarely when paused or stopped.
    // One poll at a time: skip a tick while the previous one has not answered (up to 5 s).
    let in_flight = Arc::new(AtomicBool::new(false));
    let latest = Arc::new(AtomicU64::new(0));
    let mut last = Instant::now();
    let mut sent = Instant::now();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(450));
        let (playing, reload) = {
            let player = app.state::<Player>();
            let mut s = player.lock();
            let reload = s.ctl.on_tick(now_ms());
            (s.ctl.playing, reload)
        };
        if let Some(r) = reload {
            reload_stream(&app, r);
            continue;
        }
        if !playing && last.elapsed() < Duration::from_millis(2500) {
            continue;
        }
        if in_flight.load(Ordering::Acquire) && sent.elapsed() < Duration::from_secs(5) {
            continue;
        }
        last = Instant::now();
        let Some(w) = window(&app) else { continue };
        let Some(url) = on_music_page(&w) else { continue };
        if url.path() != "/watch" {
            continue;
        }
        let call = {
            let s = app.state::<Player>();
            let s = s.lock();
            let c = &s.ctl;
            format!(
                "window.__vanish ? window.__vanish.poll({}, {}, {}, {}) : null",
                c.playing, c.muted, c.volume, c.normalize
            )
        };
        let handle = app.clone();
        let flag = in_flight.clone();
        let newest = latest.clone();
        let seq = latest.fetch_add(1, Ordering::AcqRel) + 1;
        in_flight.store(true, Ordering::Release);
        sent = Instant::now();
        // A poll that never answers frees the slot after 5 s (see above).
        w.eval_with_callback(call, move |res| {
            // A late answer to a poll already given up: old news.
            if newest.load(Ordering::Acquire) != seq {
                return;
            }
            flag.store(false, Ordering::Release);
            on_snapshot(&handle, &res);
        });
    });
}

fn on_snapshot(app: &AppHandle, raw: &str) {
    let Ok(snap) = serde_json::from_str::<Snapshot>(raw) else { return };
    let player = app.state::<Player>();
    let mut s = player.lock();
    let (t, actions) = s.ctl.on_snapshot(&snap, now_ms());

    let pb = &mut s.pb;
    pb.ytm_ready = true;
    if t.current_time > 0.0 || !pb.is_buffering {
        pb.current_time = t.current_time;
    }
    if t.duration > 0.0 {
        pb.duration = t.duration;
    }
    let (was_playing, was_buffering) = (pb.is_playing, pb.is_buffering);
    pb.is_buffering = t.is_buffering;
    if !t.is_buffering {
        pb.is_playing = t.is_playing;
    }
    pb.spectrum = t.spectrum;
    let tick = pb.clone();
    let mut state_changed = was_playing != pb.is_playing || was_buffering != pb.is_buffering;

    let (vol, muted, eq) = (s.ctl.volume, s.ctl.muted, s.eq.to_string());
    let is_playing = s.pb.is_playing;
    // Apply state changes under the lock, then emit and call the page without it: emitting
    // and the page can wait on the main thread, which may be waiting for this lock.
    let mut ended_state = None;
    for a in &actions {
        match a {
            Action::Ended => {
                // State first: the UI's "repeat one" resumes only when it sees playback stopped.
                s.pb.is_playing = false;
                s.pb.is_buffering = false;
                ended_state = Some(s.pb.clone());
                state_changed = false;
            }
            Action::AdsBlocked(n) => {
                s.pb.ad_blocked_count += u64::from(*n);
                state_changed = true;
            }
            _ => {}
        }
    }
    let final_state = state_changed.then(|| s.pb.clone());
    drop(s);

    emit_tick(app, &tick);
    for a in actions {
        match a {
            Action::Pause => agent(app, "pause()"),
            Action::Resume => agent(app, &format!("resume({vol}, {muted})")),
            Action::Release => agent(app, "release()"),
            Action::ApplyEq => agent(app, &format!("eq({eq})")),
            Action::Ended => {
                if let Some(pb) = &ended_state {
                    emit_state(app, pb);
                }
                let _ = app.emit_to("main", "track-ended", ());
            }
            Action::AdsBlocked(_) => {}
            Action::Media(m) => media_key(app, &m, is_playing),
        }
    }
    if let Some(pb) = final_state {
        emit_state(app, &pb);
    }
}

/// Windows media keys (through the page's media session): the UI owns the queue.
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

/// Android notification buttons. Play, pause and seek run here, so they work while the app's
/// page sleeps in the background; next and previous need the UI's queue.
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
    if let Some(other) = m.strip_prefix("audio:") {
        let other = match other {
            "call" => control::OtherAudio::Call,
            "music" => control::OtherAudio::Music,
            _ => control::OtherAudio::None,
        };
        player.lock().ctl.on_other_audio(other, now_ms());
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
    create_window(app, None).map_err(|e| e.to_string())?;
    let w = window(app).ok_or("player window missing")?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    // Skip expired cookies (expires 0 = session cookie).
    let lines: Vec<(String, String)> =
        cookies.iter().filter(|c| c.expires == 0 || c.expires > now).map(|c| cookie_line(c, now)).collect();
    tauri::async_runtime::spawn_blocking(move || w.set_cookies(lines)).await.map_err(|e| e.to_string())??;
    // finish_login sees the new cookies, reloads the page with them and reads the account.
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
    let _ = app.emit_to("main", "auth-changed", json!({ "loggedIn": s.pb.logged_in, "accountName": name, "accountAvatar": avatar }));
    emit_state(app, &s.pb);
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
    if was_logging_in {
        if let Some(w) = window(app) {
            let _ = w.show(false);
            let target = s.ctl.pending.as_ref().map(|p| watch_url(&p.video_id));
            let _ = w.navigate(target.unwrap_or_else(|| Url::parse(HOME).expect("static url")));
        }
    }
    if changed || was_logging_in {
        let _ = app.emit_to("main", "auth-changed", json!({ "loggedIn": logged_in, "accountName": null }));
        emit_state(app, &s.pb);
    }
    drop(s);
    if logged_in {
        refresh_account(app);
    }
}

// ───────────── commands ─────────────

/// First call from the UI: restore the last session and start the hidden player (paused).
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
    let warmup = {
        let mut s = player.lock();
        if s.started {
            return Ok(s.pb.clone());
        }
        s.started = true;
        let vol = s.ctl.set_volume(if volume > 0.0 { volume } else { 75.0 });
        let rate = s.ctl.set_rate(rate);
        s.ctl.normalize = normalize;
        s.eq = equalizer;
        s.english = language == "en";
        let id = video_id.or_else(|| track.as_ref().and_then(|t| t.get("id")).and_then(Value::as_str).map(str::to_owned));
        if let Some(id) = &id {
            s.ctl.pending = Some(control::PendingTrack { video_id: id.clone(), start_sec: position_sec, autoplay: false });
        }
        s.pb.duration = track.as_ref().and_then(|t| t.get("durationSec")).and_then(Value::as_f64).unwrap_or(0.0);
        s.pb.track = track;
        s.pb.current_time = position_sec;
        s.pb.volume = vol;
        s.pb.muted = s.ctl.muted;
        s.pb.playback_rate = rate;
        id
    };
    if let Err(e) = create_window(&app, warmup.as_deref()) {
        // Let a later init retry.
        player.lock().started = false;
        return Err(e.to_string());
    }
    start_poll_loop(app.clone());
    let logged_in = has_auth_cookies(&app);
    if logged_in {
        refresh_account(&app);
    }
    let mut s = player.lock();
    s.pb.logged_in = logged_in;
    Ok(s.pb.clone())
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
    let start = if start_sec.is_finite() { start_sec.max(0.0) } else { 0.0 };
    let call = {
        let mut s = player.lock();
        let title = track.get("title").and_then(Value::as_str).unwrap_or_default();
        let artist = track.get("artist").and_then(Value::as_str).unwrap_or_default();
        s.pb.toast_text = Some(format!("{title} — {artist}"));
        s.pb.toast_seq += 1;
        s.pb.duration = track.get("durationSec").and_then(Value::as_f64).unwrap_or(0.0);
        s.pb.track = Some(track);
        s.pb.current_time = start;
        s.pb.is_playing = autoplay;
        s.pb.is_buffering = autoplay;
        s.pb.is_favorite = is_favorite;
        s.pb.current_lyric = Value::Null;
        emit_state(&app, &s.pb);
        s.ctl.on_play_track(&id, start, autoplay, now_ms());
        let c = &s.ctl;
        format!(
            "window.__vanish ? window.__vanish.load({}, {start}, {autoplay}, {}, {}, {}) : 'navigate'",
            js_str(&id), c.volume, c.muted, c.rate
        )
    };
    if window(&app).is_none() {
        create_window(&app, Some(&id)).map_err(|e| e.to_string())?;
        return Ok(());
    }
    let w = window(&app).ok_or("player window missing")?;
    let on_watch = on_music_page(&w).is_some_and(|u| u.path() == "/watch");
    if !on_watch {
        return w.navigate(watch_url(&id));
    }
    let handle = app.clone();
    w.eval_with_callback(call, move |res| {
        if res.trim_matches('"') == "loaded" {
            let eq = handle.state::<Player>().lock().eq.to_string();
            agent(&handle, &format!("eq({eq})"));
        } else if handle.state::<Player>().lock().ctl.expects(&id) {
            // Unless another track was chosen meanwhile.
            if let Some(w) = window(&handle) {
                let _ = w.navigate(watch_url(&id));
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn player_toggle(app: AppHandle, player: State<'_, Player>, want_playing: Option<bool>) -> Result<(), String> {
    let mut s = player.lock();
    let next = want_playing.unwrap_or(!s.pb.is_playing);
    s.pb.is_playing = next;
    s.pb.is_buffering = false;
    let pb = s.pb.clone();
    let now = now_ms();
    if !next {
        s.ctl.on_pause(now);
        drop(s);
        emit_state(&app, &pb);
        emit_tick(&app, &pb);
        agent(&app, "pause()");
        return Ok(());
    }
    if s.pb.track.is_none() {
        drop(s);
        emit_state(&app, &pb);
        emit_tick(&app, &pb);
        return Ok(());
    }
    s.ctl.on_play(now);
    let (vol, muted, pending) = (s.ctl.volume, s.ctl.muted, s.ctl.pending.clone());
    let page_vid = s.ctl.page_video_id.clone();
    drop(s);
    emit_state(&app, &pb);
    emit_tick(&app, &pb);
    // Restored session, a page that left the watch view, or YouTube Music's own autoplay
    // replaced the track after it ended: load our track first.
    let w = window(&app).ok_or("player window missing")?;
    let on_watch = on_music_page(&w).is_some_and(|u| u.path() == "/watch");
    match pending {
        Some(p) if !on_watch || (!page_vid.is_empty() && page_vid != p.video_id) => {
            // Replaced by autoplay = our track had ended: start it over, with end detection re-armed.
            let ended = on_watch && page_vid != p.video_id;
            let start = if ended { 0.0 } else { p.start_sec };
            player.lock().ctl.on_play_track(&p.video_id, start, true, now_ms());
            w.navigate(watch_url(&p.video_id))
        }
        _ => {
            agent(&app, &format!("play({vol}, {muted})"));
            Ok(())
        }
    }
}

#[tauri::command]
pub async fn player_seek(app: AppHandle, player: State<'_, Player>, seconds: f64) -> Result<(), String> {
    seek_to(&app, &player, seconds);
    Ok(())
}

fn seek_to(app: &AppHandle, player: &Player, seconds: f64) {
    let app = app.clone();
    let target = if seconds.is_finite() { seconds.max(0.0) } else { 0.0 };
    let mut s = player.lock();
    s.pb.current_time = target;
    let pb = s.pb.clone();
    s.ctl.on_seek(target, now_ms());
    let playing = s.ctl.playing;
    drop(s);
    emit_tick(&app, &pb);
    emit_state(&app, &pb);
    agent(&app, &format!("seek({target}, {playing})"));
}

/// Live frequency levels for the interface's motion; `None` when nothing sounds or the page is
/// slow. The interface asks only while it is visible, so nothing runs in the background.
#[tauri::command]
pub async fn player_levels(app: AppHandle) -> Option<Vec<u8>> {
    use std::sync::atomic::{AtomicU64, Ordering};
    // One question at a time, until the page answers: on Android these share a queue with pause
    // and seek, and a stalled page must not fill it. A question lost with its page expires.
    static ASKED: AtomicU64 = AtomicU64::new(0);
    let now = now_ms();
    let before = ASKED.load(Ordering::Acquire);
    if before != 0 && now.saturating_sub(before) < 5000 {
        return None;
    }
    let w = window(&app)?;
    ASKED.store(now, Ordering::Release);
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::sync::Mutex::new(Some(tx));
    w.eval_with_callback("window.__vanish ? window.__vanish.levels() : null".into(), move |res| {
        let _ = ASKED.compare_exchange(now, 0, Ordering::AcqRel, Ordering::Relaxed);
        if let Some(tx) = tx.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = tx.send(res);
        }
    });
    let res = tokio::time::timeout(Duration::from_millis(400), rx).await.ok()?.ok()?;
    serde_json::from_str(&res).ok()
}

#[tauri::command]
pub async fn player_set_volume(app: AppHandle, player: State<'_, Player>, volume: f64) -> Result<(), String> {
    let mut s = player.lock();
    let vol = s.ctl.set_volume(volume);
    let muted = s.ctl.muted;
    s.pb.volume = vol;
    s.pb.muted = muted;
    s.pb.toast_text = Some(if s.english { format!("Volume {vol}%") } else { format!("Громкость {vol}%") });
    s.pb.toast_seq += 1;
    emit_state(&app, &s.pb);
    drop(s);
    agent(&app, &format!("volume({vol}, {muted})"));
    Ok(())
}

#[tauri::command]
pub async fn player_set_muted(app: AppHandle, player: State<'_, Player>, muted: bool) -> Result<(), String> {
    let mut s = player.lock();
    s.ctl.muted = muted;
    s.pb.muted = muted;
    emit_state(&app, &s.pb);
    drop(s);
    agent(&app, &format!("mute({muted})"));
    Ok(())
}

#[tauri::command]
pub async fn player_set_rate(app: AppHandle, player: State<'_, Player>, rate: f64) -> Result<(), String> {
    let mut s = player.lock();
    let r = s.ctl.set_rate(rate);
    s.pb.playback_rate = r;
    emit_state(&app, &s.pb);
    drop(s);
    agent(&app, &format!("rate({r})"));
    Ok(())
}

#[tauri::command]
pub async fn player_set_eq(app: AppHandle, player: State<'_, Player>, equalizer: Value) -> Result<(), String> {
    let eq = equalizer.to_string();
    player.lock().eq = equalizer;
    agent(&app, &format!("eq({eq})"));
    Ok(())
}

/// Settings the engine follows: loudness normalisation and toast language.
#[tauri::command]
pub fn player_set_options(player: State<'_, Player>, normalize: bool, language: String) {
    let mut s = player.lock();
    s.ctl.normalize = normalize;
    s.english = language == "en";
}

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
    emit_state(&app, &s.pb);
}

/// Show the player window on Google's sign-in page. Closing it (or finishing) reloads the player.
#[tauri::command]
pub async fn player_open_login(app: AppHandle, player: State<'_, Player>) -> Result<(), String> {
    // Phones: Google refuses sign-in inside apps, and the shown page would cover the app with
    // no way back. The player page stays hidden there.
    #[cfg(mobile)]
    {
        let _ = (app, player);
        return Err("Google sign-in is not available on phones".into());
    }
    #[allow(unreachable_code)]
    create_window(&app, None).map_err(|e| e.to_string())?;
    let w = window(&app).ok_or("player window missing")?;
    player.lock().logging_in = true;
    w.navigate(Url::parse(LOGIN_URL).expect("static url"))?;
    w.show(true)?;
    // Close the window by itself once YouTube Music has the account cookies.
    let handle = app.clone();
    std::thread::spawn(move || {
        for _ in 0..900 {
            std::thread::sleep(Duration::from_secs(1));
            if !handle.state::<Player>().lock().logging_in {
                return;
            }
            let on_music = window(&handle).and_then(|w| on_music_page(&w)).is_some();
            if on_music && has_auth_cookies(&handle) {
                finish_login(&handle);
                return;
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn player_logout(app: AppHandle, player: State<'_, Player>) -> Result<Playback, String> {
    {
        // The page goes away: without this the stall recovery would start the music again.
        let mut s = player.lock();
        s.ctl.on_pause(now_ms());
        s.pb.is_playing = false;
        s.pb.is_buffering = false;
        emit_state(&app, &s.pb);
    }
    // In case the data cannot be cleared and the page stays.
    agent(&app, "pause()");
    if let Some(w) = window(&app) {
        w.clear_data()?;
        let _ = w.navigate(Url::parse(HOME).expect("static url"));
    }
    crate::innertube::forget_cookies();
    let mut s = player.lock();
    s.pb.logged_in = false;
    s.pb.account_name = None;
    s.pb.account_avatar = None;
    let _ = app.emit_to("main", "auth-changed", json!({ "loggedIn": false, "accountName": null }));
    emit_state(&app, &s.pb);
    Ok(s.pb.clone())
}
