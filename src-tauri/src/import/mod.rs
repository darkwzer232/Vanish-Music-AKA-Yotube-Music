//! Import songs from Spotify / Yandex Music / files into the library.
//! Port of electron/importIpc.ts. Flow: load collections -> match on YouTube Music (progress
//! events) -> the UI saves the chosen results into its library.
//! SoundCloud: public tracks and sets by link, from the data their pages are rendered with (no
//! sign-in). Spotify sign-in needs a developer Client ID (Spotify's rule for third-party apps).

pub mod matcher;
mod parsers;
mod sources;
pub(crate) mod tokens;
#[cfg(test)]
mod tests;

use crate::innertube::parse::Track;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

/// A song as described by another service, before it is found on YouTube Music.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedTrack {
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: Option<String>,
    #[serde(default)]
    pub duration_sec: Option<u32>,
}

/// One list that can be imported: liked songs or a playlist/album.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedCollection {
    pub id: String,
    pub service: String,
    pub kind: String,
    pub name: String,
    pub tracks: Vec<ImportedTrack>,
    /// Set when the source could only return part of the list (public Spotify page = first 100).
    #[serde(default)]
    pub truncated_note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchedTrack {
    pub source: ImportedTrack,
    pub status: String,
    /// 0..1 confidence of the chosen YouTube Music track
    pub score: f64,
    pub r#match: Option<Track>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    job_id: &'a str,
    state: &'a str,
    collection_name: &'a str,
    done: usize,
    total: usize,
    matched: usize,
    weak: usize,
    missing: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionMeta {
    id: String,
    service: String,
    kind: String,
    name: String,
    truncated_note: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct CollectionResult {
    collection: CollectionMeta,
    results: Vec<MatchedTrack>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobResult {
    job_id: String,
    collections: Vec<CollectionResult>,
}

#[derive(Debug, Serialize)]
pub struct AccountStatus {
    spotify: bool,
    yandex: bool,
    soundcloud: bool,
}

/// Running match jobs, so the UI can cancel one.
#[derive(Default)]
pub struct Import(Mutex<HashMap<String, Arc<AtomicBool>>>);

const MAX_TEXT_BYTES: usize = 20 * 1024 * 1024;

fn status(app: &AppHandle) -> AccountStatus {
    let t = tokens::read(app);
    AccountStatus {
        spotify: t.spotify.is_some_and(|s| !s.refresh_token.is_empty()),
        yandex: t.yandex.is_some_and(|y| !y.access_token.is_empty()),
        soundcloud: false,
    }
}

fn stage(app: &AppHandle) -> impl Fn(&str) + '_ {
    move |text: &str| {
        let _ = app.emit_to("main", "import-stage", text);
    }
}

/// Match a list with limited parallelism (YouTube Music throttles bursts).
/// Results keep the source order; `stop` cancels between songs.
pub async fn match_all<F, Fut>(
    list: &[ImportedTrack],
    search: F,
    on_each: impl Fn(usize, &MatchedTrack) + Send + Sync + 'static,
    stop: Arc<AtomicBool>,
    concurrency: usize,
) -> Vec<MatchedTrack>
where
    F: Fn(matcher::Query) -> Fut + Clone + Send + Sync + 'static,
    Fut: Future<Output = Result<Vec<Track>, String>> + Send,
{
    let list: Arc<Vec<ImportedTrack>> = Arc::new(list.to_vec());
    let out: Arc<Mutex<Vec<Option<MatchedTrack>>>> = Arc::new(Mutex::new(vec![None; list.len()]));
    let next = Arc::new(AtomicUsize::new(0));
    let done = Arc::new(AtomicUsize::new(0));
    let on_each = Arc::new(on_each);
    let workers = concurrency.clamp(1, list.len().max(1));
    let mut handles = Vec::with_capacity(workers);
    for _ in 0..workers {
        let (list, out, next, done, on_each, stop, search) =
            (list.clone(), out.clone(), next.clone(), done.clone(), on_each.clone(), stop.clone(), search.clone());
        handles.push(tauri::async_runtime::spawn(async move {
            while !stop.load(Ordering::Relaxed) {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(t) = list.get(i) else { return };
                let r = matcher::match_one(t, &search).await;
                let n = done.fetch_add(1, Ordering::Relaxed) + 1;
                on_each(n, &r);
                out.lock().unwrap_or_else(|e| e.into_inner())[i] = Some(r);
            }
        }));
    }
    for h in handles {
        let _ = h.await;
    }
    let results = std::mem::take(&mut *out.lock().unwrap_or_else(|e| e.into_inner()));
    results.into_iter().flatten().collect()
}

// ───────────── commands ─────────────

#[tauri::command]
pub async fn import_account_status(app: AppHandle) -> Result<AccountStatus, String> {
    tauri::async_runtime::spawn_blocking(move || status(&app)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn import_spotify_redirect_uri() -> &'static str {
    sources::SPOTIFY_REDIRECT_URI
}

#[tauri::command]
pub async fn import_connect(app: AppHandle, service: String, client_id: Option<String>) -> Result<AccountStatus, String> {
    match service.as_str() {
        "spotify" => match client_id.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
            Some(cid) => sources::connect_spotify(&app, cid).await?,
            None => {
                return Err("В этой версии Spotify подключается только с Client ID своего приложения Spotify. \
                     Без него импортируйте по ссылке на плейлист или из файла экспорта."
                    .into())
            }
        },
        "yandex" => sources::connect_yandex(&app).await?,
        "soundcloud" => return Err(sources::SOUNDCLOUD_NOT_YET.into()),
        _ => return Err("Неизвестный сервис".into()),
    }
    Ok(status(&app))
}

#[tauri::command]
pub async fn import_disconnect(app: AppHandle, service: String) -> Result<AccountStatus, String> {
    tauri::async_runtime::spawn_blocking(move || disconnect(&app, &service)).await.map_err(|e| e.to_string())?
}

/// Token file and sign-in folder work: runs on a blocking thread.
fn disconnect(app: &AppHandle, service: &str) -> Result<AccountStatus, String> {
    let mut t = tokens::read(app);
    match service {
        "spotify" => t.spotify = None,
        "yandex" => {
            t.yandex = None;
            sources::forget_yandex_login(app);
        }
        _ => {}
    }
    tokens::write(app, &t)?;
    Ok(status(app))
}

#[tauri::command]
pub async fn import_load_link(app: AppHandle, url: String) -> Result<Vec<ImportedCollection>, String> {
    sources::load_from_link(&app, &url).await
}

#[tauri::command]
pub async fn import_load_account(app: AppHandle, service: String) -> Result<Vec<ImportedCollection>, String> {
    match service.as_str() {
        "spotify" => sources::load_spotify_account(&app, stage(&app)).await,
        "yandex" => sources::load_yandex_account(&app, stage(&app)).await,
        "soundcloud" => Err(sources::SOUNDCLOUD_NOT_YET.into()),
        _ => Err("Неизвестный сервис".into()),
    }
}

/// Pasted text or the content of a chosen file.
#[tauri::command]
pub async fn import_load_text(text: String, name: Option<String>) -> Result<Vec<ImportedCollection>, String> {
    // Parsing a large export is heavy: keep it off the main thread.
    tauri::async_runtime::spawn_blocking(move || load_text(text, name)).await.map_err(|e| e.to_string())?
}

fn load_text(text: String, name: Option<String>) -> Result<Vec<ImportedCollection>, String> {
    let name = name.filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "Список.txt".into());
    if text.len() > MAX_TEXT_BYTES {
        return Err(format!("{name}: файл больше 20 МБ"));
    }
    let cols = parsers::parse_import_file(&text, &name);
    if cols.is_empty() {
        return Err("Не нашёл ни одной песни. Пишите по одной на строку: «Исполнитель — Название».".into());
    }
    Ok(cols)
}

#[tauri::command]
pub async fn import_match(
    app: AppHandle,
    jobs: State<'_, Import>,
    job_id: String,
    collections: Vec<ImportedCollection>,
    language: String,
) -> Result<JobResult, String> {
    let stop = Arc::new(AtomicBool::new(false));
    jobs.0.lock().unwrap_or_else(|e| e.into_inner()).insert(job_id.clone(), stop.clone());
    let mut result = JobResult { job_id: job_id.clone(), collections: Vec::new() };
    for col in collections {
        let total = col.tracks.len();
        let counts = Arc::new(Mutex::new((0usize, 0usize, 0usize, Instant::now().checked_sub(Duration::from_secs(1)).unwrap_or_else(Instant::now))));
        let send = {
            let (app, job_id, name) = (app.clone(), job_id.clone(), col.name.clone());
            move |state: &str, done: usize, c: (usize, usize, usize)| {
                let p = Progress { job_id: &job_id, state, collection_name: &name, done, total, matched: c.0, weak: c.1, missing: c.2 };
                let _ = app.emit_to("main", "import-progress", p);
            }
        };
        send("matching", 0, (0, 0, 0));
        let (search_app, lang) = (app.clone(), language.clone());
        let search = move |q: matcher::Query| {
            let (app, lang) = (search_app.clone(), lang.clone());
            async move {
                if q.songs_only {
                    crate::innertube::search_songs(&app, &lang, &q.text).await
                } else {
                    crate::innertube::search_tracks(&app, &lang, &q.text).await
                }
            }
        };
        let on_each = {
            let (counts, send) = (counts.clone(), send.clone());
            move |done: usize, r: &MatchedTrack| {
                let mut c = counts.lock().unwrap_or_else(|e| e.into_inner());
                match r.status.as_str() {
                    "matched" => c.0 += 1,
                    "weak" => c.1 += 1,
                    _ => c.2 += 1,
                }
                if c.3.elapsed() > Duration::from_millis(150) || done == total {
                    c.3 = Instant::now();
                    send("matching", done, (c.0, c.1, c.2));
                }
            }
        };
        let results = match_all(&col.tracks, search, on_each, stop.clone(), 3).await;
        let cancelled = stop.load(Ordering::Relaxed);
        if cancelled {
            let c = *counts.lock().unwrap_or_else(|e| e.into_inner());
            send("cancelled", results.len(), (c.0, c.1, c.2));
        }
        result.collections.push(CollectionResult {
            collection: CollectionMeta { id: col.id, service: col.service, kind: col.kind, name: col.name, truncated_note: col.truncated_note },
            results,
        });
        if cancelled {
            break;
        }
    }
    jobs.0.lock().unwrap_or_else(|e| e.into_inner()).remove(&job_id);
    Ok(result)
}

#[tauri::command]
pub fn import_cancel(jobs: State<'_, Import>, job_id: String) -> bool {
    if let Some(stop) = jobs.0.lock().unwrap_or_else(|e| e.into_inner()).get(&job_id) {
        stop.store(true, Ordering::Relaxed);
    }
    true
}
