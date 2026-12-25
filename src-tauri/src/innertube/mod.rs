//! YouTube Music catalogue (innertube API) from Rust: home, search, collections, radio.
//! Ported from electron/innertube.ts. Signed-in requests reuse the player window's cookies.

pub mod parse;

use parse::{CollectionDetail, HomeShelf, SearchResponse, ShelfItem, Track};
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

const BASE: &str = "https://music.youtube.com/youtubei/v1";
const CLIENT_VERSION: &str = "1.20261118.01.00";
const ORIGIN: &str = "https://music.youtube.com";
const USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(USER_AGENT)
            // A stalled connection left Home/Search spinning forever without a timeout.
            .timeout(Duration::from_secs(15))
            .build()
            .expect("http client")
    })
}

/// `SAPISIDHASH` authorization from the account cookies, as music.youtube.com sends it.
fn auth_header(cookies: &[(String, String)], now: u64) -> Option<String> {
    let get = |name: &str| cookies.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str());
    let p1 = get("__Secure-1PAPISID");
    let p3 = get("__Secure-3PAPISID");
    let primary = get("SAPISID").or(p3).or(p1)?;
    let hash = |key: &str| sha1_smol::Sha1::from(format!("{now} {key} {ORIGIN}")).digest().to_string();
    let mut parts = vec![format!("SAPISIDHASH {now}_{}", hash(primary))];
    if let Some(k) = p1 {
        parts.push(format!("SAPISID1PHASH {now}_{}", hash(k)));
    }
    if let Some(k) = p3 {
        parts.push(format!("SAPISID3PHASH {now}_{}", hash(k)));
    }
    Some(parts.join(" "))
}

pub struct Api {
    english: bool,
    cookies: Vec<(String, String)>,
}

/// Player cookies, read at most every 30 s: an import searches once per song, and each read
/// asks the WebView (slow, and on Windows it waits for the main thread).
static COOKIES: Mutex<Option<(Instant, Vec<(String, String)>)>> = Mutex::new(None);
const COOKIE_TTL: Duration = Duration::from_secs(30);

fn cached_cookies(app: &AppHandle) -> Vec<(String, String)> {
    if let Some((at, c)) = COOKIES.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        if at.elapsed() < COOKIE_TTL {
            return c.clone();
        }
    }
    let fresh = crate::ytm::music_cookies(app);
    *COOKIES.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), fresh.clone()));
    fresh
}

/// Sign-in or sign-out: read the cookies again on the next request.
pub fn forget_cookies() {
    *COOKIES.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

impl Api {
    pub fn new(app: &AppHandle, language: &str) -> Self {
        Self { english: language == "en", cookies: cached_cookies(app) }
    }

    fn signed_in(&self) -> bool {
        auth_header(&self.cookies, 0).is_some()
    }

    async fn post(&self, endpoint: &str, payload: Value) -> Result<Value, String> {
        let (hl, gl, accept) = if self.english { ("en", "US", "en-US,en;q=0.9") } else { ("ru", "RU", "ru-RU,ru;q=0.9,en-US;q=0.8") };
        let mut body = json!({
            "context": { "client": { "clientName": "WEB_REMIX", "clientVersion": CLIENT_VERSION, "hl": hl, "gl": gl, "platform": "DESKTOP" } }
        });
        if let (Some(b), Value::Object(p)) = (body.as_object_mut(), payload) {
            b.extend(p);
        }
        let mut req = client()
            .post(format!("{BASE}/{endpoint}?prettyPrint=false"))
            .header("Origin", ORIGIN)
            .header("Referer", "https://music.youtube.com/")
            .header("X-Origin", ORIGIN)
            .header("X-YouTube-Client-Name", "67")
            .header("X-YouTube-Client-Version", CLIENT_VERSION)
            .header("Accept-Language", accept)
            .json(&body);
        if !self.cookies.is_empty() {
            let cookie = self.cookies.iter().map(|(n, v)| format!("{n}={v}")).collect::<Vec<_>>().join("; ");
            req = req.header("Cookie", cookie);
        }
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        if let Some(auth) = auth_header(&self.cookies, now) {
            req = req.header("Authorization", auth).header("X-Goog-AuthUser", "0");
        }
        let res = req.send().await.map_err(|e| format!("YouTube Music is unreachable: {e}"))?;
        if !res.status().is_success() {
            return Err(format!("YouTube Music returned HTTP {}", res.status().as_u16()));
        }
        res.json().await.map_err(|e| format!("YouTube Music sent an unreadable answer: {e}"))
    }
}

#[tauri::command]
pub async fn yt_home(app: AppHandle, language: String, params: Option<String>) -> Result<Vec<HomeShelf>, String> {
    let api = Api::new(&app, &language);
    let mut payload = json!({ "browseId": "FEmusic_home" });
    if let Some(p) = params.filter(|p| !p.is_empty()) {
        payload["params"] = json!(p);
    }
    let mut shelves = parse::parse_home_shelves(&api.post("browse", payload.clone()).await?);
    // A thin home page (new account, some regions): add the Explore shelves.
    if shelves.len() < 2 && payload.get("params").is_none() {
        if let Ok(raw) = api.post("browse", json!({ "browseId": "FEmusic_explore" })).await {
            for sh in parse::parse_home_shelves(&raw) {
                if !shelves.iter().any(|s| s.title == sh.title) {
                    shelves.push(HomeShelf { id: format!("shelf_{}", shelves.len()), ..sh });
                }
            }
        }
    }
    Ok(shelves)
}

#[tauri::command]
pub async fn yt_search(app: AppHandle, language: String, query: String) -> Result<SearchResponse, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(SearchResponse { query, ..Default::default() });
    }
    let api = Api::new(&app, &language);
    Ok(parse::parse_search(&query, &api.post("search", json!({ "query": q })).await?))
}

/// Song results of a search, for import matching (what Electron's import passed as `search`).
pub async fn search_tracks(app: &AppHandle, language: &str, query: &str) -> Result<Vec<Track>, String> {
    Ok(yt_search(app.clone(), language.to_string(), query.to_string()).await?.tracks)
}

/// YouTube Music's "Songs" search filter: official audio tracks only, no music videos or
/// uploads, so titles and artists come clean ("Title", "Artist") instead of "Artist - Title (Video)".
pub const SONGS_FILTER: &str = "EgWKAQIIAWoKEAkQBRAKEAMQBA==";

/// The "Videos" filter: music videos and listeners' uploads.
pub const VIDEOS_FILTER: &str = "EgWKAQIQAWoKEAkQBRAKEAMQBA==";

/// Songs-only search, for import matching.
pub async fn search_songs(app: &AppHandle, language: &str, query: &str) -> Result<Vec<Track>, String> {
    Api::new(app, language).search_filtered(query, SONGS_FILTER).await
}

impl Api {
    pub async fn search_filtered(&self, query: &str, filter: &str) -> Result<Vec<Track>, String> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        Ok(parse::parse_search(q, &self.post("search", json!({ "query": q, "params": filter })).await?).tracks)
    }

    /// What the player endpoint says about a video.
    pub async fn video_info(&self, video_id: &str) -> Result<Option<VideoInfo>, String> {
        let raw = self.post("player", json!({ "videoId": video_id })).await?;
        let text = |p: &str| raw.pointer(p).and_then(Value::as_str);
        Ok(text("/microformat/microformatDataRenderer/uploadDate").map(|d| VideoInfo {
            uploaded: d.to_string(),
            by_listener: text("/videoDetails/musicVideoType") == Some("MUSIC_VIDEO_TYPE_UGC"),
        }))
    }

    #[cfg(test)]
    pub fn anonymous() -> Self {
        Self { english: false, cookies: Vec::new() }
    }
}

pub struct VideoInfo {
    /// YYYY-MM-DD…
    pub uploaded: String,
    /// Uploaded by a listener, not by the artist or label.
    pub by_listener: bool,
}

#[tauri::command]
pub async fn yt_collection(app: AppHandle, language: String, browse_id: String, kind: String) -> Result<CollectionDetail, String> {
    let api = Api::new(&app, &language);
    let id = browse_id.trim().to_owned();
    let normalized = if kind == "playlist" && !["VL", "MP", "FE"].iter().any(|p| id.starts_with(p)) { format!("VL{id}") } else { id.clone() };
    let detail = match api.post("browse", json!({ "browseId": normalized })).await {
        Ok(raw) => Some(parse::parse_collection(&id, &kind, &raw)),
        Err(_) => None,
    };
    // Dynamic mixes (RDTMAK…, RDAMPL…, RDCLAK…) come back empty from browse: read them as a queue.
    if kind == "playlist" && detail.as_ref().is_none_or(|d| d.tracks.is_empty()) {
        let playlist_id = id.strip_prefix("VL").unwrap_or(&id);
        let next = json!({ "playlistId": playlist_id, "isAudioOnly": true, "enablePersistentPlaylistPanel": true });
        if let Ok(raw) = api.post("next", next).await {
            let tracks = parse::parse_next_tracks(&raw);
            if !tracks.is_empty() {
                let d = detail.as_ref();
                let title = d.map(|d| d.title.clone()).filter(|t| t != "Collection").unwrap_or_else(|| "Playlist Mix".into());
                let subtitle = d.map(|d| d.subtitle.clone()).filter(|s| !s.is_empty()).unwrap_or_else(|| {
                    if api.english { format!("{} tracks", tracks.len()) } else { format!("{} треков", tracks.len()) }
                });
                let thumbnail = d.map(|d| d.thumbnail.clone()).filter(|t| !t.is_empty()).unwrap_or_else(|| tracks[0].thumbnail.clone());
                return Ok(CollectionDetail {
                    id: id.clone(),
                    kind: "playlist".into(),
                    title,
                    subtitle,
                    description: d.and_then(|d| d.description.clone()),
                    thumbnail,
                    related: d.map(|d| d.related.clone()).unwrap_or_default(),
                    tracks,
                });
            }
        }
    }
    detail.ok_or_else(|| "Could not load this collection from YouTube Music".into())
}

#[tauri::command]
pub async fn yt_radio(app: AppHandle, language: String, video_id: String) -> Result<Vec<Track>, String> {
    let api = Api::new(&app, &language);
    let body = json!({
        "videoId": video_id,
        "playlistId": format!("RDAMVM{video_id}"),
        "isAudioOnly": true,
        "enablePersistentPlaylistPanel": true,
    });
    Ok(parse::parse_next_tracks(&api.post("next", body).await?))
}

/// The UI's CustomPlaylist for a playlist saved in the YouTube Music account.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedPlaylist {
    id: String,
    name: String,
    description: String,
    cover: Option<String>,
    tracks: Vec<Track>,
    is_ytm_synced: bool,
    browse_id: String,
    created_at: u64,
}

#[tauri::command]
pub async fn yt_synced_playlists(app: AppHandle, language: String) -> Result<Vec<SyncedPlaylist>, String> {
    let api = Api::new(&app, &language);
    if !api.signed_in() {
        return Err(if api.english {
            "Sign in with Google first to sync YouTube Music playlists".into()
        } else {
            "Сначала войдите через Google, чтобы загрузить плейлисты YouTube Music".into()
        });
    }
    let raw = api.post("browse", json!({ "browseId": "FEmusic_liked_playlists" })).await?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let mut items: Vec<ShelfItem> = parse::parse_home_shelves(&raw).into_iter().flat_map(|s| s.items).collect();
    parse::collect_two_row_items(&raw, &mut items);
    let mut out: Vec<SyncedPlaylist> = Vec::new();
    for it in items {
        let bid = it.browse_id.clone().or(it.playlist_id.clone()).unwrap_or(it.id.clone());
        if bid.is_empty() || out.iter().any(|p| p.browse_id == bid) {
            continue;
        }
        out.push(SyncedPlaylist {
            id: format!("ytm_{bid}"),
            name: it.title,
            description: it.subtitle,
            cover: Some(it.thumbnail).filter(|t| !t.is_empty()),
            tracks: Vec::new(),
            is_ytm_synced: true,
            browse_id: bid,
            created_at: now,
        });
    }
    Ok(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    logged_in: bool,
    account_name: Option<String>,
    account_avatar: Option<String>,
}

/// Who is signed in to the player window (name and avatar for the sidebar).
#[tauri::command]
pub async fn yt_account(app: AppHandle, language: String) -> Result<Account, String> {
    let api = Api::new(&app, &language);
    if !api.signed_in() {
        return Ok(Account { logged_in: false, account_name: None, account_avatar: None });
    }
    let (name, avatar) = match api.post("account/account_menu", json!({ "deviceTheme": "DEVICE_THEME_DARK" })).await {
        Ok(raw) => parse::parse_account(&raw),
        Err(_) => (None, None),
    };
    let account_name = Some(name.unwrap_or_else(|| "Google Account".into()));
    crate::ytm::set_account(&app, account_name.clone(), avatar.clone());
    Ok(Account { logged_in: true, account_name, account_avatar: avatar })
}

#[cfg(test)]
mod client_tests {
    use super::auth_header;

    #[test]
    fn sapisid_hash_matches_the_web_client_format() {
        let cookies = vec![("SAPISID".to_string(), "abc".to_string())];
        let h = auth_header(&cookies, 1700000000).unwrap();
        // sha1("1700000000 abc https://music.youtube.com")
        let expected = sha1_smol::Sha1::from("1700000000 abc https://music.youtube.com").digest().to_string();
        assert_eq!(h, format!("SAPISIDHASH 1700000000_{expected}"));
        assert!(auth_header(&[], 1).is_none());
    }
}
