//! Song lists from other services. Port of electron/importSources.ts.
//!
//!  Spotify  link: public embed page (first 100 tracks)    account: official OAuth PKCE (user's own Client ID)
//!  Yandex   link: public api.music.yandex.net endpoints     account: OAuth token in an app window
//!
//! Nothing here plays audio from those services: lists are matched to YouTube Music afterwards.

use super::parsers::mk_str;
use super::tokens::{self, SpotifyToken, YandexToken};
use super::{ImportedCollection, ImportedTrack};
use base64::Engine;
use regex::Regex;
use reqwest::Url;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::sync::{LazyLock, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
pub const SPOTIFY_REDIRECT_PORT: u16 = 43821;
pub const SPOTIFY_REDIRECT_URI: &str = "http://127.0.0.1:43821/callback";
const SPOTIFY_SCOPES: &str = "user-library-read playlist-read-private playlist-read-collaborative";
/// Public client id of the Yandex Music desktop/Android app: the only way to get a music-scoped token.
const YANDEX_OAUTH_CLIENT_ID: &str = "23cabbbdc6cd418abb4b39c32c41195d";
const YANDEX_API: &str = "https://api.music.yandex.net";
const YANDEX_LOGIN_LABEL: &str = "import-yandex";

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| reqwest::Client::builder().user_agent(UA).timeout(Duration::from_secs(15)).build().expect("http client"))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

enum Body {
    None,
    Form(Vec<(String, String)>),
}

const MAX_RESPONSE: usize = 20 * 1024 * 1024;

/// JSON (or text) with retries when rate limited; errors are short and readable.
async fn get_json(url: &str, headers: &[(&str, String)], body: Body) -> Result<Value, String> {
    let mut attempt = 0u32;
    let mut res = loop {
        let mut req = match &body {
            Body::None => client().get(url),
            Body::Form(form) => client().post(url).form(form),
        };
        for (k, v) in headers {
            req = req.header(*k, v);
        }
        let res = req.send().await.map_err(|e| format!("Сервис не отвечает: {e}"))?;
        // Rate limited: wait as asked (short waits only), then retry a few times
        if res.status().as_u16() == 429 && attempt < 4 {
            let asked = res.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok());
            let wait = asked.unwrap_or(1 << attempt).min(20);
            tokio::time::sleep(Duration::from_millis(wait * 1000 + 250)).await;
            attempt += 1;
            continue;
        }
        break res;
    };
    let status = res.status();
    if status.as_u16() == 429 {
        return Err("Сервис временно ограничил запросы — попробуйте через пару минут".into());
    }
    let mut raw = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        if raw.len() + chunk.len() > MAX_RESPONSE {
            return Err("Ответ сервиса слишком большой".into());
        }
        raw.extend_from_slice(&chunk);
    }
    let text = String::from_utf8_lossy(&raw).into_owned();
    let data: Option<Value> = serde_json::from_str(&text).ok();
    if !status.is_success() {
        let err = data.as_ref().and_then(|d| d.get("error"));
        let reason = err
            .and_then(|e| e.get("name").or_else(|| e.get("message")).and_then(Value::as_str).map(str::to_string))
            .or_else(|| err.and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
        return Err(reason);
    }
    Ok(data.unwrap_or(Value::String(text)))
}

fn s(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

fn artist_names(v: Option<&Value>) -> String {
    v.and_then(Value::as_array)
        .map(|list| list.iter().filter_map(|a| a.get("name").and_then(Value::as_str)).filter(|n| !n.is_empty()).collect::<Vec<_>>().join(", "))
        .unwrap_or_default()
}

fn ms(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).map(|m| m / 1000.0)
}

fn collection(id: String, service: &str, kind: &str, name: String, tracks: Vec<ImportedTrack>) -> ImportedCollection {
    ImportedCollection { id, service: service.into(), kind: kind.into(), name, tracks, truncated_note: None }
}

// ───────────── link dispatch ─────────────

static SPOTIFY_URI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^spotify:(playlist|album|track):([A-Za-z0-9]+)").unwrap());
static SPOTIFY_PATH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"/(playlist|album|track)/([A-Za-z0-9]+)").unwrap());
static YANDEX_HOST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^music\.yandex\.(ru|com|by|kz|uz)$").unwrap());

pub async fn load_from_link(app: &AppHandle, raw: &str) -> Result<Vec<ImportedCollection>, String> {
    let input = raw.trim();
    if let Some(c) = SPOTIFY_URI.captures(input) {
        return Ok(vec![spotify_link(app, &c[1], &c[2]).await?]);
    }
    let url = Url::parse(input).map_err(|_| "Это не похоже на ссылку".to_string())?;
    let host = url.host_str().unwrap_or("").trim_start_matches("www.");
    if host == "open.spotify.com" || host == "spotify.link" {
        let c = SPOTIFY_PATH
            .captures(url.path())
            .ok_or("Поддерживаются ссылки Spotify на плейлист, альбом или трек")?;
        return Ok(vec![spotify_link(app, &c[1], &c[2]).await?]);
    }
    if YANDEX_HOST.is_match(host) {
        return Ok(vec![yandex_link(app, &url).await?]);
    }
    if matches!(host, "soundcloud.com" | "m.soundcloud.com" | "on.soundcloud.com") {
        return Ok(vec![soundcloud_link(&url).await?]);
    }
    Err("Поддерживаются ссылки Spotify, Яндекс Музыки и SoundCloud".into())
}

pub const SOUNDCLOUD_NOT_YET: &str =
    "Вход в SoundCloud не поддерживается. Вставьте ссылку на трек или сет во вкладке «Ссылка», либо загрузите список файлом.";

// ───────────── SoundCloud ─────────────

static SC_HYDRATION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"window\.__sc_hydration\s*=\s*(\[[\s\S]*?\]);\s*</script>").unwrap());

/// "Song - Extended Mix" is a title with a version, not "Artist - Title".
static SC_VERSION_TAIL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b(mix|edit|version|remix|bootleg|vip|rework|remaster(ed)?)\b").unwrap());

/// A public SoundCloud track or set, from the data its own web page is rendered with.
async fn soundcloud_link(url: &Url) -> Result<ImportedCollection, String> {
    // m.soundcloud.com and on.soundcloud.com short links lead to the same pages.
    let mut page_url = url.clone();
    if page_url.host_str() == Some("m.soundcloud.com") {
        let _ = page_url.set_host(Some("soundcloud.com"));
    }
    page_url.set_query(None);
    let page = get_json(page_url.as_str(), &[], Body::None).await?;
    parse_soundcloud_page(page.as_str().unwrap_or(""))
}

fn sc_track(t: &Value) -> Option<ImportedTrack> {
    let title = t.get("title").and_then(Value::as_str)?;
    let meta = t.get("publisher_metadata");
    let artist = meta
        .and_then(|m| m.get("artist"))
        .and_then(Value::as_str)
        .filter(|a| !a.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| t.pointer("/user/username").and_then(Value::as_str).unwrap_or("").to_string());
    let album = meta.and_then(|m| m.get("album_title")).and_then(Value::as_str);
    let dur = t.get("full_duration").or_else(|| t.get("duration")).and_then(Value::as_f64).map(|ms| ms / 1000.0);
    // Uploads are often titled "Artist - Title": split it when the artist is just the uploader.
    let (title, artist) = match title.split_once(" - ") {
        Some((a, rest))
            if meta.and_then(|m| m.get("artist")).and_then(Value::as_str).unwrap_or("").is_empty()
                && !SC_VERSION_TAIL.is_match(rest) =>
        {
            (rest.to_string(), a.to_string())
        }
        _ => (title.to_string(), artist),
    };
    mk_str(&title, &artist, album, dur)
}

pub fn parse_soundcloud_page(html: &str) -> Result<ImportedCollection, String> {
    let none = || "SoundCloud не отдал данные страницы (трек или сет приватный, удалён или ссылка неверная)".to_string();
    let raw = SC_HYDRATION.captures(html).ok_or_else(none)?;
    let items: Value = serde_json::from_str(&raw[1]).map_err(|_| none())?;
    let find = |kind: &str| {
        items.as_array().and_then(|a| a.iter().find(|x| x.get("hydratable").and_then(Value::as_str) == Some(kind))).and_then(|x| x.get("data"))
    };
    if let Some(p) = find("playlist") {
        let all = p.get("tracks").and_then(Value::as_array).cloned().unwrap_or_default();
        let tracks: Vec<ImportedTrack> = all.iter().filter_map(sc_track).collect();
        let total = p.get("track_count").and_then(Value::as_u64).unwrap_or(all.len() as u64) as usize;
        let id = p.get("id").map(|v| v.to_string()).unwrap_or_default();
        let name = Some(s(p, "title")).filter(|n| !n.is_empty()).unwrap_or_else(|| "SoundCloud".into());
        let mut col = collection(format!("soundcloud:playlist:{id}"), "soundcloud", "playlist", name, tracks);
        if col.tracks.is_empty() {
            return Err(none());
        }
        if col.tracks.len() < total {
            col.truncated_note = Some(format!(
                "Страница SoundCloud показывает {} из {} треков сета. Остальные загрузите списком: файлом или текстом.",
                col.tracks.len(),
                total
            ));
        }
        return Ok(col);
    }
    if let Some(t) = find("sound") {
        let track = sc_track(t).ok_or_else(none)?;
        let id = t.get("id").map(|v| v.to_string()).unwrap_or_default();
        let name = track.title.clone();
        return Ok(collection(format!("soundcloud:track:{id}"), "soundcloud", "playlist", name, vec![track]));
    }
    Err("Поддерживаются ссылки SoundCloud на трек или сет (плейлист)".into())
}

// ───────────── Spotify ─────────────

async fn spotify_link(app: &AppHandle, kind: &str, id: &str) -> Result<ImportedCollection, String> {
    // With a connected account, albums and owned playlists come complete from the Web API
    let token = spotify_access_token(app).await.ok().flatten();
    if let Some(token) = &token {
        if kind == "album" {
            let album = spotify_api(token, &format!("/albums/{id}")).await?;
            let album_name = s(&album, "name");
            let tracks = spotify_paged(token, &format!("/albums/{id}/tracks?limit=50"), |it| {
                mk_str(&s(it, "name"), &artist_names(it.get("artists")), Some(&album_name), ms(it.get("duration_ms")))
            })
            .await?;
            let name = if album_name.is_empty() { "Spotify album".into() } else { album_name.clone() };
            return Ok(collection(format!("spotify:album:{id}"), "spotify", "playlist", name, tracks));
        }
        if kind == "playlist" {
            if let Ok(meta) = spotify_api(token, &format!("/playlists/{id}?fields=name")).await {
                if let Ok(tracks) = spotify_playlist_items(token, id).await {
                    let name = Some(s(&meta, "name")).filter(|n| !n.is_empty()).unwrap_or_else(|| "Spotify playlist".into());
                    return Ok(collection(format!("spotify:playlist:{id}"), "spotify", "playlist", name, tracks));
                }
            }
            // Since 2026 the items endpoint only serves playlists you own: use the embed page
        }
    }
    spotify_embed(kind, id).await
}

static NEXT_DATA: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"<script id="__NEXT_DATA__" type="application/json">([\s\S]*?)</script>"#).unwrap());

/// Public embed page: works without login, returns up to 100 tracks.
pub async fn spotify_embed(kind: &str, id: &str) -> Result<ImportedCollection, String> {
    let page = get_json(&format!("https://open.spotify.com/embed/{kind}/{id}"), &[], Body::None).await?;
    let html = page.as_str().unwrap_or("");
    parse_spotify_embed(kind, id, html)
}

pub fn parse_spotify_embed(kind: &str, id: &str, html: &str) -> Result<ImportedCollection, String> {
    let private = || "Spotify не отдал список треков (плейлист приватный?)".to_string();
    let raw = NEXT_DATA.captures(html).ok_or_else(private)?;
    let data: Value = serde_json::from_str(&raw[1]).map_err(|_| private())?;
    let entity = data.pointer("/props/pageProps/state/data/entity").filter(|e| !e.is_null()).ok_or_else(private)?;
    let list: Vec<&Value> = match entity.get("trackList").and_then(Value::as_array) {
        Some(l) => l.iter().collect(),
        None => vec![entity],
    };
    let tracks: Vec<ImportedTrack> = list
        .into_iter()
        .filter_map(|t| {
            let title = t.get("title").or_else(|| t.get("name")).and_then(Value::as_str).unwrap_or("");
            let artist = match t.get("subtitle").and_then(Value::as_str) {
                Some(sub) => sub.to_string(),
                None => artist_names(t.get("artists")),
            };
            mk_str(title, &artist, None, ms(t.get("duration")))
        })
        .collect();
    let name = [s(entity, "name"), s(entity, "title")].into_iter().find(|n| !n.is_empty()).unwrap_or_else(|| "Spotify".into());
    let mut col = collection(format!("spotify:{kind}:{id}"), "spotify", "playlist", name, tracks);
    if col.tracks.len() >= 100 {
        col.truncated_note = Some(
            "Публичная страница Spotify отдаёт только первые 100 треков. Подключите аккаунт Spotify или загрузите файл экспорта, чтобы получить весь список.".into(),
        );
    }
    Ok(col)
}

fn base64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

static CLIENT_ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^[a-f0-9]{32}$").unwrap());

/// Authorization Code + PKCE through the user's normal browser and a loopback redirect.
pub async fn connect_spotify(app: &AppHandle, client_id: &str) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let cid = client_id.trim();
    if !CLIENT_ID.is_match(cid) {
        return Err("Укажите Client ID своего приложения Spotify (32 символа) в настройках импорта".into());
    }
    let verifier = base64url(&random_bytes::<48>()?);
    let challenge = base64url(&Sha256::digest(verifier.as_bytes()));
    let state = base64url(&random_bytes::<12>()?);

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", SPOTIFY_REDIRECT_PORT))
        .await
        .map_err(|e| format!("Не удалось открыть порт {SPOTIFY_REDIRECT_PORT}: {e}"))?;
    let mut auth = Url::parse("https://accounts.spotify.com/authorize").expect("static url");
    auth.query_pairs_mut()
        .append_pair("client_id", cid)
        .append_pair("response_type", "code")
        .append_pair("redirect_uri", SPOTIFY_REDIRECT_URI)
        .append_pair("code_challenge_method", "S256")
        .append_pair("code_challenge", &challenge)
        .append_pair("scope", SPOTIFY_SCOPES)
        .append_pair("state", &state);
    app.opener().open_url(auth.as_str(), None::<&str>).map_err(|e| e.to_string())?;

    let code = tokio::time::timeout(Duration::from_secs(300), wait_for_callback(&listener, &state))
        .await
        .map_err(|_| "Время ожидания входа в Spotify истекло".to_string())??;

    let tok = spotify_token_request(&[
        ("grant_type", "authorization_code"),
        ("code", &code),
        ("redirect_uri", SPOTIFY_REDIRECT_URI),
        ("client_id", cid),
        ("code_verifier", &verifier),
    ])
    .await?;
    let mut t = tokens::read(app);
    t.spotify = Some(SpotifyToken {
        client_id: cid.to_string(),
        refresh_token: s(&tok, "refresh_token"),
        access_token: Some(s(&tok, "access_token")),
        expires_at: Some(now_ms() + (tok.get("expires_in").and_then(Value::as_u64).unwrap_or(3600).saturating_sub(60)) * 1000),
    });
    tokens::write(app, &t)
}

/// Serve the loopback redirect until Spotify sends the code (or an error) for our `state`.
async fn wait_for_callback(listener: &tokio::net::TcpListener, state: &str) -> Result<String, String> {
    let code_of = |u: &Url| crate::loopback::param(u, "code").filter(|_| crate::loopback::param(u, "state").as_deref() == Some(state));
    let url = crate::loopback::wait_redirect(listener, "/callback", |u| {
        if code_of(u).is_some() { "Spotify подключён — можно вернуться в Vanish Sound" } else { "Вход отменён" }.to_string()
    })
    .await?;
    code_of(&url).ok_or_else(|| crate::loopback::param(&url, "error").unwrap_or_else(|| "Вход в Spotify отменён".into()))
}
async fn spotify_token_request(form: &[(&str, &str)]) -> Result<Value, String> {
    let res = client()
        .post("https://accounts.spotify.com/api/token")
        .form(form)
        .send()
        .await
        .map_err(|e| format!("Spotify не отвечает: {e}"))?;
    let status = res.status();
    let data: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let msg = data
            .get("error_description")
            .or_else(|| data.get("error"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("Spotify HTTP {}", status.as_u16()));
        return Err(msg);
    }
    Ok(data)
}

async fn spotify_access_token(app: &AppHandle) -> Result<Option<String>, String> {
    let mut t = tokens::read(app);
    let Some(sp) = t.spotify.clone().filter(|sp| !sp.refresh_token.is_empty()) else { return Ok(None) };
    if let (Some(tok), Some(exp)) = (&sp.access_token, sp.expires_at) {
        if now_ms() < exp && !tok.is_empty() {
            return Ok(Some(tok.clone()));
        }
    }
    let tok = spotify_token_request(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", &sp.refresh_token),
        ("client_id", &sp.client_id),
    ])
    .await?;
    let access = s(&tok, "access_token");
    let rotated = s(&tok, "refresh_token"); // PKCE refresh tokens rotate
    t.spotify = Some(SpotifyToken {
        refresh_token: if rotated.is_empty() { sp.refresh_token.clone() } else { rotated },
        access_token: Some(access.clone()),
        expires_at: Some(now_ms() + (tok.get("expires_in").and_then(Value::as_u64).unwrap_or(3600).saturating_sub(60)) * 1000),
        ..sp
    });
    tokens::write(app, &t)?;
    Ok(Some(access))
}

async fn spotify_api(token: &str, path_or_url: &str) -> Result<Value, String> {
    let url = if path_or_url.starts_with("http") { path_or_url.to_string() } else { format!("https://api.spotify.com/v1{path_or_url}") };
    get_json(&url, &[("Authorization", format!("Bearer {token}"))], Body::None).await
}

async fn spotify_paged(token: &str, first: &str, map: impl Fn(&Value) -> Option<ImportedTrack>) -> Result<Vec<ImportedTrack>, String> {
    let mut out = Vec::new();
    let mut next = Some(first.to_string());
    while let Some(url) = next.take() {
        if out.len() >= 10_000 {
            break;
        }
        let page = spotify_api(token, &url).await?;
        for it in page.get("items").and_then(Value::as_array).into_iter().flatten() {
            if let Some(t) = map(it) {
                out.push(t);
            }
        }
        next = page.get("next").and_then(Value::as_str).map(str::to_string);
    }
    Ok(out)
}

fn spotify_item_track(it: &Value) -> Option<ImportedTrack> {
    // The field was renamed "track" -> "item" in the 2026 playlist API
    let t = it.get("item").filter(|v| !v.is_null()).or_else(|| it.get("track")).filter(|v| v.is_object())?;
    if t.get("type").and_then(Value::as_str) == Some("episode") {
        return None;
    }
    let album = t.get("album").map(|a| s(a, "name"));
    mk_str(&s(t, "name"), &artist_names(t.get("artists")), album.as_deref(), ms(t.get("duration_ms")))
}

async fn spotify_playlist_items(token: &str, id: &str) -> Result<Vec<ImportedTrack>, String> {
    match spotify_paged(token, &format!("/playlists/{id}/items?limit=100"), spotify_item_track).await {
        Ok(t) => Ok(t),
        // older endpoint, still accepted for some tokens
        Err(_) => spotify_paged(token, &format!("/playlists/{id}/tracks?limit=100"), spotify_item_track).await,
    }
}

pub async fn load_spotify_account(app: &AppHandle, stage: impl Fn(&str)) -> Result<Vec<ImportedCollection>, String> {
    let token = spotify_access_token(app).await?.ok_or(
        "Подключите Spotify с Client ID своего приложения Spotify (настройки импорта). Вход без Client ID в этой версии пока не работает.",
    )?;
    let me = spotify_api(&token, "/me").await?;
    stage("Spotify: любимые треки…");
    let liked = spotify_paged(&token, "/me/tracks?limit=50", spotify_item_track).await?;
    let mut out = vec![collection("spotify:likes".into(), "spotify", "likes", "Spotify — Любимые треки".into(), liked)];

    let mut playlists = Vec::new();
    let mut next = Some("/me/playlists?limit=50".to_string());
    while let Some(url) = next.take() {
        let page = spotify_api(&token, &url).await?;
        playlists.extend(page.get("items").and_then(Value::as_array).into_iter().flatten().filter(|p| p.is_object()).cloned());
        next = page.get("next").and_then(Value::as_str).map(str::to_string);
    }
    let my_id = s(&me, "id");
    for pl in playlists {
        let (id, name) = (s(&pl, "id"), s(&pl, "name"));
        stage(&format!("Spotify: {name}…"));
        let owned = pl.get("owner").map(|o| s(o, "id")) == Some(my_id.clone()) || pl.get("collaborative") == Some(&Value::Bool(true));
        let col = if owned {
            spotify_playlist_items(&token, &id).await.map(|tracks| collection(format!("spotify:playlist:{id}"), "spotify", "playlist", name.clone(), tracks))
        } else {
            spotify_embed("playlist", &id).await
        };
        // Skipped: playlists Spotify refuses (deleted, region-locked, editorial)
        if let Ok(mut col) = col {
            if !col.tracks.is_empty() {
                if !name.is_empty() {
                    col.name = name;
                }
                out.push(col);
            }
        }
    }
    Ok(out)
}

// ───────────── Yandex Music ─────────────

fn yandex_headers(app: &AppHandle) -> Vec<(&'static str, String)> {
    let mut h = vec![("X-Yandex-Music-Client", "YandexMusicAndroid/24023621".to_string()), ("Accept-Language", "ru".to_string())];
    if let Some(y) = tokens::read(app).yandex {
        h.push(("Authorization", format!("OAuth {}", y.access_token)));
    }
    h
}

async fn yandex_api(app: &AppHandle, path: &str, form: Option<Vec<(String, String)>>) -> Result<Value, String> {
    let body = form.map(Body::Form).unwrap_or(Body::None);
    match get_json(&format!("{YANDEX_API}{path}"), &yandex_headers(app), body).await {
        Ok(data) => Ok(data.get("result").cloned().unwrap_or(Value::Null)),
        Err(e) if e.to_lowercase().contains("legal") => {
            Err("Яндекс Музыка недоступна из вашего региона. Попробуйте импорт из файла или списка.".into())
        }
        Err(e) => Err(e),
    }
}

fn yandex_track(t: &Value) -> Option<ImportedTrack> {
    if !t.is_object() {
        return None;
    }
    let title = s(t, "title");
    let title = match t.get("version").and_then(Value::as_str).filter(|v| !v.is_empty()) {
        Some(v) => format!("{title} ({v})"),
        None => title,
    };
    let album = t.pointer("/albums/0/title").and_then(Value::as_str);
    mk_str(&title, &artist_names(t.get("artists")), album, ms(t.get("durationMs")))
}

static Y_USER_PLAYLIST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"/users/([^/]+)/playlists/([0-9]+)").unwrap());
static Y_UUID_PLAYLIST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"/playlists/([\w-]{8,})").unwrap());
static Y_TRACK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"/album/([0-9]+)/track/([0-9]+)").unwrap());
static Y_ALBUM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"/album/([0-9]+)").unwrap());

fn encode(s: &str) -> String {
    reqwest::Url::parse("http://x/").map(|mut u| {
        u.path_segments_mut().expect("base").push(s);
        u.path().trim_start_matches('/').to_string()
    })
    .unwrap_or_default()
}

async fn yandex_link(app: &AppHandle, url: &Url) -> Result<ImportedCollection, String> {
    let p = url.path();
    if let Some(c) = Y_USER_PLAYLIST.captures(p) {
        let r = yandex_api(app, &format!("/users/{}/playlists/{}", encode(&c[1]), &c[2]), None).await?;
        return yandex_playlist_result(&r, format!("yandex:{}:{}", &c[1], &c[2]));
    }
    if let Some(c) = Y_UUID_PLAYLIST.captures(p) {
        let r = yandex_api(app, &format!("/playlist/{}", &c[1]), None).await?;
        return yandex_playlist_result(&r, format!("yandex:uuid:{}", &c[1]));
    }
    if let Some(c) = Y_TRACK.captures(p) {
        let r = yandex_api(app, &format!("/tracks/{}", &c[2]), None).await?;
        let t = yandex_track(r.get(0).unwrap_or(&r));
        let name = t.as_ref().map(|t| t.title.clone()).unwrap_or_else(|| "Яндекс трек".into());
        return Ok(collection(format!("yandex:track:{}", &c[2]), "yandex", "playlist", name, t.into_iter().collect()));
    }
    if let Some(c) = Y_ALBUM.captures(p) {
        let r = yandex_api(app, &format!("/albums/{}/with-tracks", &c[1]), None).await?;
        let tracks = r
            .get("volumes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_array)
            .flatten()
            .filter_map(yandex_track)
            .collect();
        let name = Some(s(&r, "title")).filter(|n| !n.is_empty()).unwrap_or_else(|| "Яндекс альбом".into());
        return Ok(collection(format!("yandex:album:{}", &c[1]), "yandex", "playlist", name, tracks));
    }
    Err("Поддерживаются ссылки Яндекс Музыки на плейлист, альбом или трек".into())
}

fn yandex_playlist_result(r: &Value, id: String) -> Result<ImportedCollection, String> {
    let tracks: Vec<_> = r
        .get("tracks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|it| yandex_track(it.get("track").filter(|t| !t.is_null()).unwrap_or(it)))
        .collect();
    if tracks.is_empty() && r.get("trackCount").and_then(Value::as_u64).unwrap_or(0) > 0 {
        return Err("Плейлист приватный: подключите аккаунт Яндекса, чтобы импортировать его".into());
    }
    let name = Some(s(r, "title")).filter(|n| !n.is_empty()).unwrap_or_else(|| "Яндекс плейлист".into());
    Ok(collection(id, "yandex", "playlist", name, tracks))
}

/// The OAuth token from a redirect URL fragment (`#access_token=...`).
pub fn token_from_fragment(url: &str) -> Option<String> {
    let hash = url.split_once('#')?.1;
    Url::parse(&format!("http://x/?{hash}"))
        .ok()?
        .query_pairs()
        .find(|(k, _)| k == "access_token")
        .map(|(_, v)| v.into_owned())
        .filter(|v| !v.is_empty())
}

fn login_data_dir(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| d.join("import-yandex"))
}

/// Sign in on oauth.yandex.ru inside an app window and keep the token from the redirect.
pub async fn connect_yandex(app: &AppHandle) -> Result<(), String> {
    // Phones have one window only: the sign-in window cannot open there.
    #[cfg(mobile)]
    {
        let _ = app;
        return Err("Вход в Яндекс доступен только на компьютере. На телефоне импортируйте по ссылке или из файла.".into());
    }
    #[allow(unreachable_code)]
    if let Some(w) = app.get_webview_window(YANDEX_LOGIN_LABEL) {
        let _ = w.set_focus();
        return Err("Окно входа в Яндекс уже открыто".into());
    }
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Option<String>>();
    let on_nav = tx.clone();
    let mut builder = WebviewWindowBuilder::new(
        app,
        YANDEX_LOGIN_LABEL,
        WebviewUrl::External(
            Url::parse(&format!("https://oauth.yandex.ru/authorize?response_type=token&client_id={YANDEX_OAUTH_CLIENT_ID}")).expect("static url"),
        ),
    )
    .title("Яндекс — вход")
    .inner_size(520.0, 720.0)
    .on_navigation(move |url| {
        if let Some(tok) = token_from_fragment(url.as_str()) {
            let _ = on_nav.send(Some(tok));
            return false;
        }
        true
    });
    if let Some(dir) = login_data_dir(app) {
        builder = builder.data_directory(dir);
    }
    let win = builder.build().map_err(|e| e.to_string())?;
    let on_close = tx.clone();
    win.on_window_event(move |e| {
        if matches!(e, WindowEvent::Destroyed) {
            let _ = on_close.send(None);
        }
    });
    // The token can also arrive as an in-page fragment change that is not a navigation.
    let poll_win = win.clone();
    let poll_tx = tx.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let Ok(url) = poll_win.url() else { break };
            if let Some(tok) = token_from_fragment(url.as_str()) {
                let _ = poll_tx.send(Some(tok));
                break;
            }
        }
    });
    drop(tx);
    let token = rx.recv().await.flatten();
    let _ = win.destroy();
    let token = token.ok_or("Вход в Яндекс отменён")?;
    let mut t = tokens::read(app);
    t.yandex = Some(YandexToken { access_token: token });
    tokens::write(app, &t)
}

pub async fn load_yandex_account(app: &AppHandle, stage: impl Fn(&str)) -> Result<Vec<ImportedCollection>, String> {
    if tokens::read(app).yandex.is_none() {
        return Err("Сначала подключите аккаунт Яндекса".into());
    }
    let status = yandex_api(app, "/account/status", None).await?;
    let uid = status.pointer("/account/uid").map(|u| match u {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    });
    let uid = uid.filter(|u| !u.is_empty() && u != "null").ok_or("Токен Яндекса устарел — подключите аккаунт заново")?;

    stage("Яндекс: «Мне нравится»…");
    let likes = yandex_api(app, &format!("/users/{uid}/likes/tracks"), None).await?;
    let ids: Vec<String> = likes
        .pointer("/library/tracks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|t| {
            let id = match t.get("id") {
                Some(Value::String(s)) => s.clone(),
                Some(v) => v.to_string(),
                None => String::new(),
            };
            match t.get("albumId").filter(|a| !a.is_null()) {
                Some(a) => format!("{id}:{}", a.as_str().map(str::to_string).unwrap_or_else(|| a.to_string())),
                None => id,
            }
        })
        .collect();
    let mut liked = Vec::new();
    for chunk in ids.chunks(100) {
        let form = vec![("track-ids".to_string(), chunk.join(",")), ("with-positions".to_string(), "false".to_string())];
        let r = yandex_api(app, "/tracks", Some(form)).await?;
        liked.extend(r.as_array().into_iter().flatten().filter_map(yandex_track));
    }
    let mut out = vec![collection("yandex:likes".into(), "yandex", "likes", "Яндекс — Мне нравится".into(), liked)];

    let lists = yandex_api(app, &format!("/users/{uid}/playlists/list"), None).await?;
    for pl in lists.as_array().into_iter().flatten() {
        stage(&format!("Яндекс: {}…", s(pl, "title")));
        let kind = pl.get("kind").map(|k| k.to_string().trim_matches('"').to_string()).unwrap_or_default();
        if let Ok(r) = yandex_api(app, &format!("/users/{uid}/playlists/{kind}"), None).await {
            if let Ok(col) = yandex_playlist_result(&r, format!("yandex:{uid}:{kind}")) {
                if !col.tracks.is_empty() {
                    out.push(col);
                }
            }
        }
    }
    Ok(out)
}

pub fn forget_yandex_login(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(YANDEX_LOGIN_LABEL) {
        let _ = w.destroy();
    }
    // Cookies of the sign-in window; the folder may stay locked until the app restarts.
    if let Some(dir) = login_data_dir(app) {
        let _ = std::fs::remove_dir_all(dir);
    }
}
