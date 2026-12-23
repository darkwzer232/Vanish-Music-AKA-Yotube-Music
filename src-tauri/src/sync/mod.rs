//! Sync between the user's devices through their own Supabase project (docs/sync-setup.md).
//!
//! Three documents per user: `library` (favorites, playlists, history, searches), `settings`
//! (minus this device's own keys) and `session` (what is playing, to continue elsewhere).
//! One task owns the connection. It pulls every minute and pushes a few seconds after the UI
//! saves something; library and settings are merged three-way (merge.rs) against the last
//! version both sides agreed on, and every write names that version, so two devices writing
//! at once cannot overwrite each other: the loser pulls, merges and writes again.

pub mod auth;
pub mod merge;

use crate::store::Store;
use reqwest::{StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;

const POLL: Duration = Duration::from_secs(60);
/// While this device is in use and not playing, look for another device's changes this often.
const PEEK: Duration = Duration::from_secs(5);
const DEBOUNCE: Duration = Duration::from_secs(3);
const SESSION_EVERY: Duration = Duration::from_secs(20);
const MAX_QUEUE: usize = 200;

pub struct Config {
    pub url: String,
    pub key: String,
}

/// The Vanish Sound project. The publishable key is public by design: RLS limits every
/// signed-in user to their own rows (see supabase/schema.sql).
const DEFAULT_URL: &str = "https://mslwspebemzxphvquvva.supabase.co";
const DEFAULT_KEY: &str = "sb_publishable_D6tGrL60cuBqWFmvmV72Vw_NQMzZ35u";

/// The project URL and publishable key: from settings, else VANISH_SUPABASE_URL /
/// VANISH_SUPABASE_KEY at build time, else the Vanish Sound project.
pub fn config(app: &AppHandle) -> Option<Config> {
    let settings = app.state::<Store>().get("settings").ok().flatten().unwrap_or(Value::Null);
    let pick = |k: &str, built: Option<&str>| {
        settings.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).or(built).map(str::to_string)
    };
    let url = pick("syncUrl", Some(option_env!("VANISH_SUPABASE_URL").unwrap_or(DEFAULT_URL)))?;
    let key = pick("syncKey", Some(option_env!("VANISH_SUPABASE_KEY").unwrap_or(DEFAULT_KEY)))?;
    valid_url(&url).map(|url| Config { url, key })
}

/// `https://<ref>.supabase.co` (or a local http://127.0.0.1 / localhost instance), no path.
pub fn valid_url(raw: &str) -> Option<String> {
    let u = Url::parse(raw.trim()).ok()?;
    let local = matches!(u.host_str(), Some("127.0.0.1" | "localhost"));
    let ok = (u.scheme() == "https" || (u.scheme() == "http" && local))
        && u.host_str().is_some()
        && u.path() == "/"
        && u.query().is_none()
        && u.username().is_empty();
    ok.then(|| u.as_str().trim_end_matches('/').to_string())
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    configured: bool,
    signed_in: bool,
    email: Option<String>,
    busy: bool,
    /// Unix ms of the last successful sync.
    last_sync: Option<u64>,
    error: Option<String>,
    /// Playing on another device: { device, track, positionSec, queue, queueIndex }.
    remote_session: Option<Value>,
}

enum Msg {
    Changed,
    Playback { track_id: Option<String>, position: f64, playing: bool },
    Now(oneshot::Sender<Status>),
    SignedIn(auth::Tokens, oneshot::Sender<Status>),
    SignOut(oneshot::Sender<Status>),
    Token(oneshot::Sender<Result<String, String>>),
}

pub struct Sync {
    tx: mpsc::UnboundedSender<Msg>,
    status: Mutex<Status>,
    ready: watch::Receiver<bool>,
    login_cancel: Mutex<Option<oneshot::Sender<()>>>,
}

impl Sync {
    pub fn start(app: &AppHandle) -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        let (ready_tx, ready) = watch::channel(false);
        tauri::async_runtime::spawn(Actor::new(app.clone(), ready_tx).run(rx));
        Self { tx, status: Default::default(), ready, login_cancel: Mutex::new(None) }
    }
}

/// The UI saved the library or the settings.
/// A document the UI saved from a copy older than `cur`: its changes since `base`, put on top.
pub fn rebase(kind: &str, base: Option<&Value>, ui: &Value, cur: &Value) -> Value {
    if kind != "library" {
        let doc = merge::settings_doc;
        // There was no file: what the UI has are the defaults, not the user's choices.
        let base = base.filter(|b| b.as_object().is_some_and(|o| !o.is_empty())).or(Some(ui));
        return merge::apply_settings(ui, &merge::merge_settings(base.map(doc).as_ref(), &doc(ui), &doc(cur)));
    }
    let doc = merge::library_doc;
    let mut theirs = doc(cur);
    // Histories are joined, so a cleared one would come back: leave out what was cleared.
    let plays = |v: &Value| v.get("history").and_then(Value::as_array).cloned().unwrap_or_default();
    if let (true, Some(b)) = (plays(ui).is_empty(), base) {
        let cleared = plays(b);
        if let Some(h) = theirs.get_mut("history").and_then(Value::as_array_mut) {
            h.retain(|e| !cleared.contains(e));
        }
    }
    let mut out = merge::merge_library(base.map(doc).as_ref(), &doc(ui), &theirs);
    let session = |v: &Value| v.get("lastSession").cloned();
    let same = base.is_some_and(|b| session(b) == session(ui));
    if let (Some(o), Some(ls)) = (out.as_object_mut(), if same { session(cur) } else { session(ui) }) {
        o.insert("lastSession".into(), ls);
    }
    out
}

pub fn local_changed(app: &AppHandle, name: &str) {
    if let (Some(s), true) = (app.try_state::<Sync>(), matches!(name, "library" | "settings")) {
        let _ = s.tx.send(Msg::Changed);
    }
}

/// Player state and ticks: keeps the position of the shared session fresh while playing.
pub fn on_playback(app: &AppHandle, track: Option<&Value>, playing: bool, position: f64) {
    if let Some(s) = app.try_state::<Sync>() {
        let track_id = track.and_then(|t| t.get("id")).and_then(Value::as_str).map(str::to_string);
        let _ = s.tx.send(Msg::Playback { track_id, position, playing });
    }
}

#[tauri::command]
pub fn sync_status(s: tauri::State<'_, Sync>) -> Status {
    s.status.lock().map(|s| s.clone()).unwrap_or_default()
}

#[tauri::command]
pub async fn sync_sign_in(app: AppHandle, s: tauri::State<'_, Sync>) -> Result<Status, String> {
    let cfg = config(&app).ok_or("Укажите адрес проекта Supabase (https://….supabase.co) и его publishable key")?;
    let (cancel_tx, cancel_rx) = oneshot::channel();
    if let Some(old) = s.login_cancel.lock().map_err(|e| e.to_string())?.replace(cancel_tx) {
        let _ = old.send(());
    }
    let tokens = auth::sign_in(&app, &cfg, cancel_rx).await?;
    auth::save(&app, &tokens.saved)?;
    let (tx, rx) = oneshot::channel();
    s.tx.send(Msg::SignedIn(tokens, tx)).map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sync_sign_out(s: tauri::State<'_, Sync>) -> Result<Status, String> {
    if let Some(c) = s.login_cancel.lock().map_err(|e| e.to_string())?.take() {
        let _ = c.send(());
    }
    let (tx, rx) = oneshot::channel();
    s.tx.send(Msg::SignOut(tx)).map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

/// A fresh access token of the signed-in sync user (the sign-in handoff writes with it).
pub async fn access_token(app: &AppHandle) -> Result<String, String> {
    let s = app.try_state::<Sync>().ok_or("sync not started")?;
    let (tx, rx) = oneshot::channel();
    s.tx.send(Msg::Token(tx)).map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())?
}

/// Where the social features (supabase/social.sql) talk to: the sync project and the signed-in
/// user. None until the user signs in to sync.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialSession {
    url: String,
    key: String,
    user_id: String,
    email: String,
}

#[tauri::command]
pub fn social_session(app: AppHandle) -> Option<SocialSession> {
    let cfg = config(&app)?;
    let saved = auth::load(&app, &cfg.url)?;
    Some(SocialSession { url: cfg.url, key: cfg.key, user_id: saved.user_id, email: saved.email })
}

/// A fresh access token for the social client (refreshed here, never stored in the page).
#[tauri::command]
pub async fn social_token(app: AppHandle) -> Result<String, String> {
    access_token(&app).await
}

#[tauri::command]
pub async fn sync_now(s: tauri::State<'_, Sync>) -> Result<Status, String> {
    let (tx, rx) = oneshot::channel();
    s.tx.send(Msg::Now(tx)).map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

/// Resolves once the first sync after start is done (or after 4 s offline), so the player
/// restores the session that is newest across devices.
#[tauri::command]
pub async fn sync_ready(s: tauri::State<'_, Sync>) -> Result<(), String> {
    let mut rx = s.ready.clone();
    let _ = tokio::time::timeout(Duration::from_secs(4), rx.wait_for(|r| *r)).await;
    Ok(())
}

// ───────────── persisted state ─────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Base {
    version: i64,
    data: Value,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    device_id: String,
    user_id: String,
    /// The project the merge bases below came from; another project starts from scratch.
    #[serde(default)]
    project: String,
    docs: HashMap<String, Base>,
}

fn state_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("sync-state.json"))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn device_name() -> String {
    if cfg!(target_os = "android") {
        return "Android".into();
    }
    std::env::var("COMPUTERNAME").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "PC".into()).chars().take(60).collect()
}

/// The user is looking at this device. Android freezes a silent app in the background anyway.
fn in_use(app: &AppHandle) -> bool {
    cfg!(mobile) || app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false)
}

/// What decides "the same session": the track and the queue, not the position.
fn session_key(doc: &Value) -> Value {
    let ids = |v: Option<&Value>| -> Vec<Value> {
        v.and_then(Value::as_array).map(|a| a.iter().map(|t| t.get("id").cloned().unwrap_or(Value::Null)).collect()).unwrap_or_default()
    };
    json!([doc.pointer("/track/id"), doc.get("queueIndex"), ids(doc.get("queue"))])
}

fn has_track(doc: &Value) -> bool {
    doc.pointer("/track/id").and_then(Value::as_str).is_some_and(|s| !s.is_empty())
}

/// A session from another device, with the time since it was saved added if it was playing.
pub fn continued_session(doc: &Value, now: u64) -> Value {
    let mut pos = doc.get("positionSec").and_then(Value::as_f64).unwrap_or(0.0);
    if doc.get("isPlaying").and_then(Value::as_bool) == Some(true) {
        let saved = doc.get("savedAt").and_then(Value::as_u64).unwrap_or(now);
        pos += now.saturating_sub(saved) as f64 / 1000.0;
        if let Some(d) = doc.pointer("/track/durationSec").and_then(Value::as_f64).filter(|d| *d > 5.0) {
            pos = pos.min(d - 3.0);
        }
    }
    json!({
        "device": doc.get("device").cloned().unwrap_or(json!("")),
        "track": doc.get("track").cloned().unwrap_or(Value::Null),
        "positionSec": pos.max(0.0).floor(),
        "queue": doc.get("queue").cloned().unwrap_or(json!([])),
        "queueIndex": doc.get("queueIndex").cloned().unwrap_or(json!(0)),
    })
}

enum Fail {
    /// The access token was refused: refresh it and retry once.
    Unauthorized,
    /// The session ended on the server; it is dropped and the user shows as signed out.
    SignedOut,
    Other(String),
}

impl From<String> for Fail {
    fn from(s: String) -> Self {
        Fail::Other(s)
    }
}

struct Row {
    data: Value,
    version: i64,
}

// ───────────── the task ─────────────

struct Actor {
    app: AppHandle,
    http: reqwest::Client,
    saved: Option<auth::Saved>,
    access: Option<(String, Instant)>,
    state: State,
    status: Status,
    ready: watch::Sender<bool>,
    started: bool,
    dirty_at: Option<Instant>,
    next_poll: Instant,
    next_peek: Instant,
    playback: (Option<String>, f64, bool),
    last_session_push: Option<Instant>,
}

impl Actor {
    fn new(app: AppHandle, ready: watch::Sender<bool>) -> Self {
        let mut state: State = state_path(&app)
            .and_then(|p| std::fs::read(p).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        if state.device_id.is_empty() {
            let mut raw = [0u8; 12];
            let _ = getrandom::fill(&mut raw);
            state.device_id = raw.iter().map(|b| format!("{b:02x}")).collect();
        }
        let saved = config(&app).and_then(|cfg| auth::load(&app, &cfg.url));
        Self {
            app,
            http: reqwest::Client::builder().timeout(Duration::from_secs(20)).build().unwrap_or_default(),
            saved,
            access: None,
            state,
            status: Status::default(),
            ready,
            started: false,
            dirty_at: None,
            next_poll: Instant::now(),
            next_peek: Instant::now() + PEEK,
            playback: (None, 0.0, false),
            last_session_push: None,
        }
    }

    async fn run(mut self, mut rx: mpsc::UnboundedReceiver<Msg>) {
        self.refresh_status();
        self.tick().await; // first sync right away
        self.started = true;
        let _ = self.ready.send(true);
        loop {
            let wake = self.dirty_at.map_or(self.next_poll, |d| (d + DEBOUNCE).min(self.next_poll));
            let peek = self.next_peek;
            tokio::select! {
                msg = rx.recv() => match msg {
                    Some(m) => self.handle(m).await,
                    None => return,
                },
                _ = tokio::time::sleep_until(wake) => self.tick().await,
                _ = tokio::time::sleep_until(peek) => self.peek().await,
            }
        }
    }

    async fn handle(&mut self, msg: Msg) {
        match msg {
            Msg::Changed => {
                self.refresh_status();
                if self.saved.is_some() {
                    self.dirty_at = Some(Instant::now());
                }
            }
            Msg::Playback { track_id, position, playing } => {
                let toggled = playing != self.playback.2 || track_id != self.playback.0;
                self.playback = (track_id, position, playing);
                let due = self.last_session_push.is_none_or(|t| t.elapsed() >= SESSION_EVERY);
                if self.saved.is_some() && self.started && (toggled || (playing && due)) {
                    self.push_session_position().await;
                }
            }
            Msg::Now(reply) => {
                self.tick().await;
                let _ = reply.send(self.status.clone());
            }
            Msg::SignedIn(tokens, reply) => {
                if self.state.user_id != tokens.saved.user_id || self.state.project != tokens.saved.project {
                    self.state.docs.clear();
                    self.state.user_id = tokens.saved.user_id.clone();
                    self.state.project = tokens.saved.project.clone();
                }
                self.access = Some((tokens.access_token, Instant::now() + Duration::from_secs(tokens.expires_in)));
                self.saved = Some(tokens.saved);
                self.refresh_status();
                self.tick().await;
                let _ = reply.send(self.status.clone());
            }
            Msg::Token(reply) => {
                let res = match config(&self.app) {
                    None => Err("Синхронизация не настроена".to_string()),
                    Some(_) if self.saved.is_none() => {
                        Err("Сначала войдите в синхронизацию через GitHub (Настройки)".to_string())
                    }
                    Some(cfg) => self.token(&cfg).await.map_err(|e| match e {
                        Fail::Unauthorized => "Supabase отклонил вход — войдите снова".to_string(),
                        Fail::SignedOut => "Вход истёк — войдите в синхронизацию снова".to_string(),
                        Fail::Other(e) => e,
                    }),
                };
                let _ = reply.send(res);
            }
            Msg::SignOut(reply) => {
                if let (Some(cfg), Some((token, _))) = (config(&self.app), self.access.as_ref()) {
                    auth::sign_out(&cfg, token).await;
                }
                auth::forget(&self.app);
                self.saved = None;
                self.access = None;
                self.state.docs.clear();
                self.state.user_id.clear();
                self.state.project.clear();
                self.save_state();
                self.update(|s| {
                    s.error = None;
                    s.remote_session = None;
                    s.last_sync = None;
                });
                self.refresh_status();
                let _ = reply.send(self.status.clone());
            }
        }
    }

    fn update(&mut self, f: impl FnOnce(&mut Status)) {
        let mut next = self.status.clone();
        f(&mut next);
        if next == self.status {
            return;
        }
        self.status = next.clone();
        if let Some(s) = self.app.try_state::<Sync>() {
            if let Ok(mut cur) = s.status.lock() {
                *cur = next.clone();
            }
        }
        let _ = self.app.emit_to("main", "sync-status", next);
    }

    fn refresh_status(&mut self) {
        let configured = config(&self.app).is_some();
        let (signed_in, email) = (self.saved.is_some(), self.saved.as_ref().map(|s| s.email.clone()));
        self.update(|s| {
            s.configured = configured;
            s.signed_in = signed_in;
            s.email = email;
        });
    }

    /// False when the state did not reach the disk.
    fn save_state(&self) -> bool {
        let Some(p) = state_path(&self.app) else { return false };
        serde_json::to_value(&self.state).is_ok_and(|v| crate::store::write(&p, &v).is_ok())
    }

    /// One sync round, with the status kept up to date.
    async fn tick(&mut self) {
        self.dirty_at = None;
        self.next_poll = Instant::now() + POLL;
        let Some(cfg) = config(&self.app) else { return };
        // The project was changed in settings: that session belongs to the old one.
        if self.saved.as_ref().is_some_and(|s| s.project != cfg.url) {
            self.drop_session();
        }
        if self.saved.is_none() {
            return;
        }
        self.update(|s| s.busy = true);
        let mut result = self.round(&cfg).await;
        if matches!(result, Err(Fail::Unauthorized)) {
            self.access = None;
            result = self.round(&cfg).await;
        }
        let ok = result.is_ok();
        let err = match result {
            Ok(()) => None,
            Err(Fail::Unauthorized) => Some("Supabase отклонил вход — войдите снова".to_string()),
            Err(Fail::SignedOut) => None,
            Err(Fail::Other(e)) => Some(e),
        };
        self.update(|s| {
            s.busy = false;
            s.error = err;
            if ok {
                s.last_sync = Some(now_ms());
            }
        });
        self.refresh_status();
    }

    /// A cheap look at the versions only: a full round when another device wrote something.
    async fn peek(&mut self) {
        self.next_peek = Instant::now() + PEEK;
        if self.saved.is_none() || self.dirty_at.is_some() || self.playback.2 || !in_use(&self.app) {
            return;
        }
        let Some(cfg) = config(&self.app) else { return };
        let changed = match self.token(&cfg).await {
            Ok(token) => self.changed_elsewhere(&cfg, &token).await,
            Err(_) => None,
        };
        match changed {
            Some(true) => {
                self.tick().await;
                if self.status.error.is_some() {
                    self.next_peek = Instant::now() + POLL;
                }
            }
            Some(false) => {}
            None => self.next_peek = Instant::now() + POLL, // offline or refused: the round reports it
        }
    }

    async fn changed_elsewhere(&self, cfg: &Config, token: &str) -> Option<bool> {
        let res = self.rest(cfg, token, reqwest::Method::GET, "?select=kind,version").send().await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        let rows: Vec<Value> = res.json().await.ok()?;
        Some(rows.iter().any(|r| {
            let base = r.get("kind").and_then(Value::as_str).and_then(|k| self.state.docs.get(k));
            base.map(|b| b.version) != r.get("version").and_then(Value::as_i64)
        }))
    }

    fn drop_session(&mut self) {
        auth::forget(&self.app);
        self.saved = None;
        self.access = None;
        self.state.docs.clear();
        self.state.user_id.clear();
        self.state.project.clear();
        self.save_state();
        self.refresh_status();
    }

    async fn token(&mut self, cfg: &Config) -> Result<String, Fail> {
        // The project was changed in settings: never show the old one's tokens to the new address.
        if self.saved.as_ref().is_some_and(|s| s.project != cfg.url) {
            self.drop_session();
            return Err(Fail::SignedOut);
        }
        if let Some((t, exp)) = &self.access {
            if *exp > Instant::now() + Duration::from_secs(60) {
                return Ok(t.clone());
            }
        }
        let saved = self.saved.clone().ok_or(Fail::Other("not signed in".into()))?;
        match auth::refresh(cfg, &saved.refresh_token).await {
            Ok(t) => {
                auth::save(&self.app, &t.saved)?;
                self.access = Some((t.access_token.clone(), Instant::now() + Duration::from_secs(t.expires_in)));
                self.saved = Some(t.saved);
                Ok(t.access_token)
            }
            Err((true, _)) => {
                // Revoked or expired on the server: show as signed out, not as an error.
                self.drop_session();
                Err(Fail::SignedOut)
            }
            Err((false, e)) => Err(Fail::Other(e)),
        }
    }

    async fn round(&mut self, cfg: &Config) -> Result<(), Fail> {
        let token = self.token(cfg).await?;
        for _ in 0..3 {
            let rows = self.fetch(cfg, &token).await?;
            let mut settled = true;
            for kind in ["settings", "library"] {
                settled &= self.sync_doc(cfg, &token, kind, rows.get(kind)).await?;
            }
            settled &= self.sync_session(cfg, &token, rows.get("session")).await?;
            self.save_state();
            if settled {
                return Ok(());
            }
        }
        Err(Fail::Other("Другое устройство пишет одновременно — повторю через минуту".into()))
    }

    // ───────────── Supabase Data API ─────────────

    async fn fail(res: reqwest::Response) -> Fail {
        let status = res.status();
        if status == StatusCode::UNAUTHORIZED {
            return Fail::Unauthorized;
        }
        let body: Value = res.json().await.unwrap_or(Value::Null);
        let msg = body.get("message").and_then(Value::as_str).unwrap_or("");
        if body.get("code").and_then(Value::as_str) == Some("PGRST205") || status == StatusCode::NOT_FOUND {
            return Fail::Other("В проекте нет таблицы sync_documents — выполните supabase/schema.sql в SQL Editor".into());
        }
        Fail::Other(format!("Supabase {}: {msg}", status.as_u16()))
    }

    fn rest(&self, cfg: &Config, token: &str, method: reqwest::Method, query: &str) -> reqwest::RequestBuilder {
        self.http
            .request(method, format!("{}/rest/v1/sync_documents{query}", cfg.url))
            .header("apikey", &cfg.key)
            .bearer_auth(token)
    }

    async fn fetch(&self, cfg: &Config, token: &str) -> Result<HashMap<String, Row>, Fail> {
        let res = self
            .rest(cfg, token, reqwest::Method::GET, "?select=kind,data,version")
            .send()
            .await
            .map_err(|e| format!("Supabase недоступен: {e}"))?;
        if !res.status().is_success() {
            return Err(Self::fail(res).await);
        }
        let rows: Vec<Value> = res.json().await.map_err(|e| e.to_string())?;
        Ok(rows
            .into_iter()
            .filter_map(|r| {
                let kind = r.get("kind")?.as_str()?.to_string();
                let version = r.get("version")?.as_i64()?;
                Some((kind, Row { data: r.get("data").cloned().unwrap_or(Value::Null), version }))
            })
            .collect())
    }

    /// Writes a document; `Ok(None)` means another device wrote first (pull and merge again).
    async fn write(&self, cfg: &Config, token: &str, kind: &str, over: Option<i64>, data: &Value) -> Result<Option<i64>, Fail> {
        let body = json!({ "kind": kind, "data": data, "device": device_name() });
        let req = match over {
            None => self.rest(cfg, token, reqwest::Method::POST, ""),
            Some(v) => self.rest(cfg, token, reqwest::Method::PATCH, &format!("?kind=eq.{kind}&version=eq.{v}")),
        };
        let res = req
            .header("Prefer", "return=representation")
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("Supabase недоступен: {e}"))?;
        if res.status() == StatusCode::CONFLICT {
            return Ok(None); // inserted by another device a moment ago
        }
        if !res.status().is_success() {
            return Err(Self::fail(res).await);
        }
        let rows: Vec<Value> = res.json().await.map_err(|e| e.to_string())?;
        Ok(rows.first().and_then(|r| r.get("version")).and_then(Value::as_i64))
    }

    // ───────────── documents ─────────────

    /// Library or settings. Returns false when the write lost a race (round again).
    async fn sync_doc(&mut self, cfg: &Config, token: &str, kind: &str, remote: Option<&Row>) -> Result<bool, Fail> {
        // The local file was lost: without a base the merge adds the server's copy instead of
        // reading the empty document as "everything was deleted".
        let base = self.state.docs.get(kind).cloned();
        let lost = base.is_some() && self.app.state::<Store>().is_lost(kind);
        let base = base.filter(|_| !lost);
        let remote_unchanged = matches!((remote, &base), (Some(r), Some(b)) if r.version == b.version);
        let mut merged = Value::Null;
        let mut applied = None;
        let rev = self.app.state::<Store>().update(kind, |cur| {
            let cur = cur.unwrap_or_else(|| json!({}));
            let local = if kind == "library" { merge::library_doc(&cur) } else { merge::settings_doc(&cur) };
            merged = match remote {
                Some(r) if !remote_unchanged => {
                    let b = base.as_ref().map(|b| &b.data);
                    if kind == "library" {
                        merge::merge_library(b, &local, &r.data)
                    } else if lost {
                        // Local settings are only the defaults: the server's win.
                        merge::merge_settings(Some(&local), &local, &r.data)
                    } else {
                        merge::merge_settings(b, &local, &r.data)
                    }
                }
                _ => local.clone(),
            };
            if merged == local {
                return None;
            }
            let mut full = if kind == "library" { merged.clone() } else { merge::apply_settings(&cur, &merged) };
            if let (Some(o), Some(ls)) = (full.as_object_mut(), cur.get("lastSession").filter(|_| kind == "library")) {
                o.insert("lastSession".into(), ls.clone());
            }
            applied = Some(full.clone());
            Some(full)
        })?;
        if let Some(data) = applied {
            let _ = self.app.emit_to("main", "sync-apply", json!({ "kind": kind, "data": data, "rev": rev }));
        }
        if let Some(r) = remote.filter(|r| r.data == merged) {
            self.state.docs.insert(kind.into(), Base { version: r.version, data: merged });
            self.settle(kind);
            return Ok(true);
        }
        match self.write(cfg, token, kind, remote.map(|r| r.version), &merged).await? {
            Some(version) => {
                self.state.docs.insert(kind.into(), Base { version, data: merged });
                self.settle(kind);
                Ok(true)
            }
            None => Ok(false),
        }
    }

    /// Both sides agree. The new base must be on disk before the "lost" mark goes.
    fn settle(&self, kind: &str) {
        let store = self.app.state::<Store>();
        if store.is_lost(kind) && self.save_state() {
            store.restored(kind);
        }
    }

    fn local_session(&self) -> Value {
        let lib = self.app.state::<Store>().get("library").ok().flatten().unwrap_or(Value::Null);
        let ls = lib.get("lastSession").cloned().unwrap_or(json!({}));
        let track = ls.get("track").cloned().unwrap_or(Value::Null);
        let same = track.get("id").and_then(Value::as_str).is_some() && track.get("id").and_then(Value::as_str) == self.playback.0.as_deref();
        let queue: Vec<Value> = ls.get("queue").and_then(Value::as_array).map(|q| q.iter().take(MAX_QUEUE).cloned().collect()).unwrap_or_default();
        json!({
            "track": track,
            "queue": queue,
            "queueIndex": ls.get("queueIndex").cloned().unwrap_or(json!(0)),
            "positionSec": if same { self.playback.1 } else { ls.get("positionSec").and_then(Value::as_f64).unwrap_or(0.0) },
            "isPlaying": same && self.playback.2,
            "deviceId": self.state.device_id,
            "device": device_name(),
            "savedAt": now_ms(),
        })
    }

    /// What is playing. The newest session wins; one from another device is offered in the
    /// UI while this app is open, and taken over silently only at start.
    async fn sync_session(&mut self, cfg: &Config, token: &str, remote: Option<&Row>) -> Result<bool, Fail> {
        let local = self.local_session();
        let base = self.state.docs.get("session").cloned();
        let local_changed = has_track(&local) && base.as_ref().is_none_or(|b| session_key(&b.data) != session_key(&local));
        let Some(r) = remote else {
            if !has_track(&local) {
                return Ok(true);
            }
            return self.push_session(cfg, token, None, local).await;
        };
        let remote_changed = base.as_ref().is_none_or(|b| b.version != r.version);
        let foreign = r.data.get("deviceId").and_then(Value::as_str) != Some(self.state.device_id.as_str());

        if !remote_changed || !foreign || !has_track(&r.data) {
            if local_changed {
                return self.push_session(cfg, token, Some(r.version), local).await;
            }
            self.state.docs.insert("session".into(), Base { version: r.version, data: local });
            return Ok(true);
        }
        // Another device played something since we last looked.
        let continued = continued_session(&r.data, now_ms());
        if !self.started && !local_changed {
            self.take_session(&continued);
            self.state.docs.insert("session".into(), Base { version: r.version, data: r.data.clone() });
            return Ok(true);
        }
        if local_changed && self.playback.2 {
            // this device is playing something newer: it becomes the session
            return self.push_session(cfg, token, Some(r.version), local).await;
        }
        let offer = (session_key(&r.data) != session_key(&local)).then_some(continued);
        self.update(|s| s.remote_session = offer);
        self.state.docs.insert("session".into(), Base { version: r.version, data: local });
        Ok(true)
    }

    async fn push_session(&mut self, cfg: &Config, token: &str, over: Option<i64>, local: Value) -> Result<bool, Fail> {
        match self.write(cfg, token, "session", over, &local).await? {
            Some(version) => {
                self.state.docs.insert("session".into(), Base { version, data: local });
                self.last_session_push = Some(Instant::now());
                self.update(|s| s.remote_session = None);
                Ok(true)
            }
            None => Ok(false),
        }
    }

    /// Position updates while playing: one small write, a full round only on a conflict.
    async fn push_session_position(&mut self) {
        self.last_session_push = Some(Instant::now());
        let Some(cfg) = config(&self.app) else { return };
        let local = self.local_session();
        let Some(base) = self.state.docs.get("session").cloned() else {
            self.dirty_at = Some(Instant::now());
            return;
        };
        // only the device that owns the session moves its position
        if !has_track(&local) || session_key(&base.data) != session_key(&local) {
            self.dirty_at = Some(Instant::now());
            return;
        }
        let Ok(token) = self.token(&cfg).await else { return };
        match self.write(&cfg, &token, "session", Some(base.version), &local).await {
            Ok(Some(version)) => {
                self.state.docs.insert("session".into(), Base { version, data: local });
                self.save_state();
            }
            Ok(None) => self.dirty_at = Some(Instant::now()),
            Err(_) => {}
        }
    }

    /// At start: continue where another device stopped (the player has not loaded yet).
    fn take_session(&self, s: &Value) {
        let mut applied = None;
        let rev = self.app.state::<Store>().update("library", |cur| {
            let mut lib = cur.unwrap_or_else(|| json!({}));
            let volume = lib.pointer("/lastSession/volume").cloned().unwrap_or(json!(75));
            lib.as_object_mut()?.insert(
                "lastSession".into(),
                json!({
                    "track": s["track"],
                    "positionSec": s["positionSec"],
                    "volume": volume,
                    "queue": s["queue"],
                    "queueIndex": s["queueIndex"],
                }),
            );
            applied = Some(lib.clone());
            Some(lib)
        });
        if let (Some(data), Ok(rev)) = (applied, rev) {
            let _ = self.app.emit_to("main", "sync-apply", json!({ "kind": "library", "data": data, "rev": rev }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_urls() {
        assert_eq!(valid_url("https://abcd.supabase.co/").as_deref(), Some("https://abcd.supabase.co"));
        assert_eq!(valid_url(" https://abcd.supabase.co ").as_deref(), Some("https://abcd.supabase.co"));
        assert_eq!(valid_url("http://127.0.0.1:54321").as_deref(), Some("http://127.0.0.1:54321"));
        assert_eq!(valid_url("http://abcd.supabase.co"), None);
        assert_eq!(valid_url("https://abcd.supabase.co/rest/v1"), None);
        assert_eq!(valid_url("https://user@abcd.supabase.co"), None);
        assert_eq!(valid_url("abcd.supabase.co"), None);
    }

    #[test]
    fn session_identity_ignores_position() {
        let a = json!({ "track": { "id": "x" }, "queueIndex": 1, "queue": [{ "id": "w" }, { "id": "x" }], "positionSec": 10 });
        let mut b = a.clone();
        b["positionSec"] = json!(99);
        assert_eq!(session_key(&a), session_key(&b));
        b["queueIndex"] = json!(0);
        assert_ne!(session_key(&a), session_key(&b));
    }

    #[test]
    fn continuing_adds_elapsed_time_only_when_playing() {
        let doc = json!({ "device": "PC", "track": { "id": "x", "durationSec": 200 }, "positionSec": 50.4, "isPlaying": true, "savedAt": 1_000_000u64 });
        assert_eq!(continued_session(&doc, 1_030_000)["positionSec"], 80.0);
        assert_eq!(continued_session(&doc, 9_000_000)["positionSec"], 197.0);
        let mut paused = doc.clone();
        paused["isPlaying"] = json!(false);
        assert_eq!(continued_session(&paused, 9_000_000)["positionSec"], 50.0);
    }
}
