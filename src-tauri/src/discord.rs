//! Discord "Listening to" status over Discord's local IPC pipe. Port of electron/discord.ts.
//! One task owns the connection; the player sends it the playback state (cheap, never blocks).

use serde::Serialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, oneshot};

const OP_HANDSHAKE: u32 = 0;
const OP_FRAME: u32 = 1;
const OP_CLOSE: u32 = 2;
const OP_PING: u32 = 3;
const OP_PONG: u32 = 4;
const MAX_FRAME: usize = 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Status {
    connected: bool,
    username: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TrackInfo {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub thumbnail: String,
}

impl TrackInfo {
    /// From the player's track JSON (the UI's Track type).
    pub fn from_json(v: &Value) -> Option<Self> {
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let id = s("id");
        if id.is_empty() {
            return None;
        }
        Some(Self { id, title: s("title"), artist: s("artist"), album: v.get("album").and_then(Value::as_str).map(str::to_string), thumbnail: s("thumbnail") })
    }
}

enum Msg {
    Configure { enabled: bool, client_id: String },
    Playback { track: TrackInfo, playing: bool, position: f64, duration: f64 },
    Reconnect(oneshot::Sender<Status>),
    Frame(u64, u32, Value),
    Closed(u64),
}

pub struct Discord {
    tx: mpsc::UnboundedSender<Msg>,
    status: std::sync::Mutex<Status>,
}

impl Discord {
    pub fn start(app: &AppHandle) -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        let actor = Actor::new(app.clone(), tx.clone());
        tauri::async_runtime::spawn(actor.run(rx));
        Self { tx, status: Default::default() }
    }
}

/// Called with every playback state and tick; the actor decides what to send.
pub fn on_playback(app: &AppHandle, track: Option<&Value>, playing: bool, position: f64, duration: f64) {
    let (Some(d), Some(track)) = (app.try_state::<Discord>(), track.and_then(TrackInfo::from_json)) else { return };
    let _ = d.tx.send(Msg::Playback { track, playing, position, duration });
}

pub fn configure(app: &AppHandle, enabled: bool, client_id: &str) {
    if let Some(d) = app.try_state::<Discord>() {
        let _ = d.tx.send(Msg::Configure { enabled, client_id: client_id.trim().to_string() });
    }
}

#[tauri::command]
pub fn discord_status(d: tauri::State<'_, Discord>) -> Status {
    d.status.lock().map(|s| s.clone()).unwrap_or_default()
}

#[tauri::command]
pub async fn discord_reconnect(d: tauri::State<'_, Discord>) -> Result<Status, String> {
    let (tx, rx) = oneshot::channel();
    d.tx.send(Msg::Reconnect(tx)).map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

fn frame(op: u32, payload: &Value) -> Vec<u8> {
    let body = serde_json::to_vec(payload).unwrap_or_default();
    let mut out = Vec::with_capacity(8 + body.len());
    out.extend_from_slice(&op.to_le_bytes());
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend_from_slice(&body);
    out
}

async fn read_frame<R: AsyncReadExt + Unpin>(r: &mut R) -> std::io::Result<(u32, Value)> {
    let mut head = [0u8; 8];
    r.read_exact(&mut head).await?;
    let op = u32::from_le_bytes(head[..4].try_into().expect("4 bytes"));
    let len = u32::from_le_bytes(head[4..].try_into().expect("4 bytes")) as usize;
    if len > MAX_FRAME {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "Malformed Discord IPC frame"));
    }
    let mut body = vec![0u8; len];
    r.read_exact(&mut body).await?;
    Ok((op, serde_json::from_slice(&body).unwrap_or(Value::Null)))
}

fn nonce() -> String {
    let mut b = [0u8; 16];
    let _ = getrandom::fill(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unix_now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Discord rejects strings shorter than 2 characters; long ones are cut.
fn safe_str(s: &str, fallback: &str) -> String {
    let t = if s.trim().is_empty() { fallback.trim() } else { s.trim() };
    if t.chars().count() < 2 {
        format!("{t}\u{3164}")
    } else {
        t.chars().take(120).collect()
    }
}

pub fn activity(track: &TrackInfo, playing: bool, position: f64, duration: f64, now: i64) -> Value {
    let artist = if playing { track.artist.clone() } else { format!("{} · Paused", track.artist) };
    let id_enc = track.id.replace(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_', "");
    let thumb = if track.thumbnail.starts_with("http") && track.thumbnail.len() <= 256 {
        track.thumbnail.clone()
    } else {
        format!("https://i.ytimg.com/vi/{id_enc}/hqdefault.jpg")
    };
    let mut act = json!({
        "type": 2, // Listening
        "status_display_type": 1,
        "details": safe_str(&track.title, "Vanish Sound"),
        "state": safe_str(&artist, "YouTube Music"),
        "assets": {
            "large_text": safe_str(track.album.as_deref().unwrap_or("Vanish Sound"), "Vanish Sound"),
            "large_image": thumb,
        },
        "buttons": [{ "label": "Listen on YouTube Music", "url": format!("https://music.youtube.com/watch?v={id_enc}") }],
    });
    if playing && duration > 1.0 {
        let start = now - position.max(0.0).floor() as i64;
        act["timestamps"] = json!({ "start": start, "end": start + duration.floor().max(1.0) as i64 });
    }
    act
}

#[cfg(windows)]
type Pipe = tokio::net::windows::named_pipe::NamedPipeClient;

struct Actor {
    app: AppHandle,
    tx: mpsc::UnboundedSender<Msg>,
    enabled: bool,
    client_id: String,
    #[cfg(windows)]
    writer: Option<tokio::io::WriteHalf<Pipe>>,
    conn_id: u64,
    last_attempt: Option<Instant>,
    status: Status,
    last: Option<(TrackInfo, bool, f64, f64)>,
    sent: Option<(String, bool, Instant, f64)>,
}

impl Actor {
    fn new(app: AppHandle, tx: mpsc::UnboundedSender<Msg>) -> Self {
        Self {
            app,
            tx,
            enabled: false,
            client_id: String::new(),
            #[cfg(windows)]
            writer: None,
            conn_id: 0,
            last_attempt: None,
            status: Status::default(),
            last: None,
            sent: None,
        }
    }

    async fn run(mut self, mut rx: mpsc::UnboundedReceiver<Msg>) {
        while let Some(msg) = rx.recv().await {
            match msg {
                Msg::Configure { enabled, client_id } => {
                    let changed = self.client_id != client_id;
                    self.enabled = enabled;
                    self.client_id = client_id;
                    if !enabled {
                        self.clear().await;
                        self.disconnect().await;
                        self.set_status(Status::default());
                    } else {
                        if changed {
                            self.disconnect().await;
                        }
                        self.resend(true).await;
                    }
                }
                Msg::Playback { track, playing, position, duration } => {
                    // A jump in position (seek) is sent at once, like Electron's seek handler did.
                    let jumped = match &self.sent {
                        Some((id, was_playing, at, pos)) if *id == track.id && *was_playing && playing => {
                            (pos + at.elapsed().as_secs_f64() - position).abs() > 3.0
                        }
                        _ => false,
                    };
                    self.last = Some((track, playing, position, duration));
                    self.send_activity(jumped).await;
                }
                Msg::Reconnect(reply) => {
                    self.resend(true).await;
                    let _ = reply.send(self.status.clone());
                }
                Msg::Frame(id, op, body) if id == self.conn_id => self.on_frame(op, body).await,
                Msg::Closed(id) if id == self.conn_id => {
                    #[cfg(windows)]
                    {
                        self.writer = None;
                    }
                    self.set_status(Status::default());
                }
                _ => {}
            }
        }
    }

    async fn resend(&mut self, force: bool) {
        if self.last.is_some() {
            self.send_activity(force).await;
        } else {
            self.ensure_connected(force).await;
        }
    }

    fn set_status(&mut self, next: Status) {
        if self.status == next {
            return;
        }
        self.status = next.clone();
        if let Some(d) = self.app.try_state::<Discord>() {
            if let Ok(mut s) = d.status.lock() {
                *s = next.clone();
            }
        }
        let _ = self.app.emit_to("main", "discord-status", next);
    }

    fn connected(&self) -> bool {
        #[cfg(windows)]
        {
            self.writer.is_some()
        }
        #[cfg(not(windows))]
        {
            false
        }
    }

    async fn ensure_connected(&mut self, force: bool) -> bool {
        if !self.enabled {
            return false;
        }
        if self.connected() {
            return true;
        }
        if self.client_id.is_empty() {
            self.set_status(Status { connected: false, username: None, error: Some("Client ID is empty".into()) });
            return false;
        }
        if !force && self.last_attempt.is_some_and(|t| t.elapsed() < Duration::from_secs(10)) {
            return false;
        }
        self.last_attempt = Some(Instant::now());
        self.connect().await
    }

    #[cfg(not(windows))]
    async fn connect(&mut self) -> bool {
        self.set_status(Status { connected: false, username: None, error: Some("Discord status works on Windows only".into()) });
        false
    }

    #[cfg(windows)]
    async fn connect(&mut self) -> bool {
        use tokio::net::windows::named_pipe::ClientOptions;
        let mut last_err = "Discord Desktop is not running".to_string();
        for i in 0..10 {
            let Ok(mut pipe) = ClientOptions::new().open(format!(r"\\?\pipe\discord-ipc-{i}")) else { continue };
            let hello = frame(OP_HANDSHAKE, &json!({ "v": 1, "client_id": self.client_id }));
            if pipe.write_all(&hello).await.is_err() {
                continue;
            }
            let ready = tokio::time::timeout(Duration::from_millis(1500), Self::await_ready(&mut pipe)).await;
            // Discord 2.0 opens a pipe that answers the handshake but drops SET_ACTIVITY
            // (discord-ipc-0 here, the working one was discord-ipc-1): probe with an empty
            // activity and skip a pipe that does not answer it.
            let ready = match ready {
                Ok(Ok(user)) => match Self::probe_activity(&mut pipe).await {
                    Ok(()) => Ok(Ok(user)),
                    Err(e) => {
                        last_err = e;
                        continue;
                    }
                },
                other => other,
            };
            match ready {
                Ok(Ok(user)) => {
                    let (mut reader, writer) = tokio::io::split(pipe);
                    self.conn_id += 1;
                    let (id, tx) = (self.conn_id, self.tx.clone());
                    tauri::async_runtime::spawn(async move {
                        while let Ok((op, body)) = read_frame(&mut reader).await {
                            if tx.send(Msg::Frame(id, op, body)).is_err() {
                                return;
                            }
                        }
                        let _ = tx.send(Msg::Closed(id));
                    });
                    self.writer = Some(writer);
                    self.set_status(Status { connected: true, username: Some(user), error: None });
                    return true;
                }
                Ok(Err(e)) => last_err = e,
                Err(_) => {}
            }
        }
        self.set_status(Status { connected: false, username: None, error: Some(last_err) });
        false
    }

    /// Clears our activity and waits for Discord's SET_ACTIVITY reply: proof that this pipe
    /// really shows the status, not only answers the handshake.
    #[cfg(windows)]
    async fn probe_activity(pipe: &mut Pipe) -> Result<(), String> {
        let nonce = nonce();
        let probe = json!({ "cmd": "SET_ACTIVITY", "args": { "pid": std::process::id(), "activity": null }, "nonce": nonce });
        pipe.write_all(&frame(OP_FRAME, &probe)).await.map_err(|e| e.to_string())?;
        let wait = async {
            loop {
                let (op, msg) = read_frame(pipe).await.map_err(|e| e.to_string())?;
                match op {
                    OP_PING => {
                        let _ = pipe.write_all(&frame(OP_PONG, &msg)).await;
                    }
                    OP_CLOSE => return Err("Discord closed IPC connection".to_string()),
                    OP_FRAME if msg.get("nonce").and_then(Value::as_str) == Some(nonce.as_str()) => return Ok(()),
                    _ => {}
                }
            }
        };
        tokio::time::timeout(Duration::from_millis(2000), wait)
            .await
            .unwrap_or_else(|_| Err("Discord did not answer on this IPC pipe".to_string()))
    }

    /// Handshake answer: the READY event (with the user name) or Discord's reason for closing.
    #[cfg(windows)]
    async fn await_ready(pipe: &mut Pipe) -> Result<String, String> {
        loop {
            let (op, msg) = read_frame(pipe).await.map_err(|e| e.to_string())?;
            match op {
                OP_PING => {
                    let _ = pipe.write_all(&frame(OP_PONG, &msg)).await;
                }
                OP_CLOSE => {
                    let code = msg.get("code").map(|c| c.to_string()).unwrap_or_default();
                    let text = msg.get("message").and_then(Value::as_str).unwrap_or("Discord closed IPC connection");
                    return Err(format!("{code} {text}").trim().to_string());
                }
                OP_FRAME if msg.get("evt").and_then(Value::as_str) == Some("READY") => {
                    let user = msg.pointer("/data/user");
                    let name = ["username", "global_name"]
                        .iter()
                        .find_map(|k| user.and_then(|u| u.get(*k)).and_then(Value::as_str).filter(|s| !s.is_empty()))
                        .unwrap_or("Discord");
                    return Ok(name.to_string());
                }
                _ => {}
            }
        }
    }

    async fn on_frame(&mut self, op: u32, msg: Value) {
        match op {
            OP_PING => {
                self.write(OP_PONG, &msg).await;
            }
            OP_CLOSE => {
                self.disconnect().await;
                self.set_status(Status::default());
            }
            OP_FRAME => {
                let connected = self.connected();
                let username = self.status.username.clone();
                if msg.get("evt").and_then(Value::as_str) == Some("ERROR") {
                    let err = msg.pointer("/data/message").and_then(Value::as_str).unwrap_or("Discord RPC error").to_string();
                    self.set_status(Status { connected, username, error: Some(err) });
                } else if msg.get("cmd").and_then(Value::as_str) == Some("SET_ACTIVITY") && self.status.error.is_some() {
                    self.set_status(Status { connected, username, error: None });
                }
            }
            _ => {}
        }
    }

    async fn write(&mut self, op: u32, payload: &Value) -> bool {
        #[cfg(windows)]
        if let Some(w) = self.writer.as_mut() {
            if w.write_all(&frame(op, payload)).await.is_ok() {
                return true;
            }
            self.writer = None;
        }
        let _ = (op, payload);
        false
    }

    async fn clear(&mut self) {
        if self.connected() {
            let payload = json!({ "cmd": "SET_ACTIVITY", "args": { "pid": std::process::id(), "activity": null }, "nonce": nonce() });
            self.write(OP_FRAME, &payload).await;
        }
        self.sent = None;
    }

    async fn disconnect(&mut self) {
        if self.connected() {
            self.write(OP_CLOSE, &json!({})).await;
        }
        #[cfg(windows)]
        {
            self.writer = None;
        }
        self.conn_id += 1; // frames from the old pipe are ignored
    }

    async fn send_activity(&mut self, force: bool) {
        let Some((track, playing, position, duration)) = self.last.clone() else { return };
        if !self.enabled || self.client_id.is_empty() {
            return;
        }
        let changed = self.sent.as_ref().is_none_or(|(id, p, _, _)| *id != track.id || *p != playing);
        let fresh = self.sent.as_ref().is_some_and(|(_, _, at, _)| at.elapsed() < Duration::from_secs(12));
        if !force && !changed && fresh {
            return;
        }
        if !self.ensure_connected(force).await {
            return;
        }
        let payload = json!({
            "cmd": "SET_ACTIVITY",
            "args": { "pid": std::process::id(), "activity": activity(&track, playing, position, duration, unix_now()) },
            "nonce": nonce(),
        });
        if self.write(OP_FRAME, &payload).await {
            self.sent = Some((track.id.clone(), playing, Instant::now(), position));
        } else {
            self.set_status(Status::default());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track() -> TrackInfo {
        TrackInfo { id: "dQw4w9WgXcQ".into(), title: "X".into(), artist: "Rick Astley".into(), album: None, thumbnail: String::new() }
    }

    #[test]
    fn frames_are_little_endian_with_length() {
        let f = frame(OP_FRAME, &json!({"a":1}));
        assert_eq!(&f[..4], &1u32.to_le_bytes());
        assert_eq!(&f[4..8], &7u32.to_le_bytes());
        assert_eq!(&f[8..], br#"{"a":1}"#);
    }

    #[test]
    fn activity_matches_electron() {
        let a = activity(&track(), true, 30.4, 213.0, 1_000);
        assert_eq!(a["details"], "X\u{3164}");
        assert_eq!(a["state"], "Rick Astley");
        assert_eq!(a["assets"]["large_text"], "Vanish Sound");
        assert_eq!(a["assets"]["large_image"], "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
        assert_eq!(a["timestamps"]["start"], 970);
        assert_eq!(a["timestamps"]["end"], 1183);
        assert_eq!(a["buttons"][0]["url"], "https://music.youtube.com/watch?v=dQw4w9WgXcQ");

        let paused = activity(&track(), false, 30.0, 213.0, 1_000);
        assert_eq!(paused["state"], "Rick Astley · Paused");
        assert!(paused.get("timestamps").is_none());
    }

    #[test]
    fn read_frame_round_trip_and_rejects_huge() {
        tauri::async_runtime::block_on(async {
            let bytes = frame(OP_PING, &json!({"x":"y"}));
            let (op, body) = read_frame(&mut bytes.as_slice()).await.unwrap();
            assert_eq!((op, body), (OP_PING, json!({"x":"y"})));
            let mut huge = Vec::new();
            huge.extend_from_slice(&1u32.to_le_bytes());
            huge.extend_from_slice(&(u32::MAX).to_le_bytes());
            assert!(read_frame(&mut huge.as_slice()).await.is_err());
        });
    }
}
