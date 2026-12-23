//! Song lyrics from LRCLIB (lrclib.net), synced when available. Ported from electron/lyrics.ts.
//! Found lyrics are cached in memory (last 150 tracks) and on disk (lyrics-cache/<id>.json).

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

const MEM_LIMIT: usize = 150;
/// Most lyrics files kept on disk; the oldest go first.
const DISK_LIMIT: usize = 2000;
const USER_AGENT: &str = concat!(
    "VanishSound/",
    env!("CARGO_PKG_VERSION"),
    " (https://github.com/darkwzer232/Vanish-Music-AKA-Youtube-Music)"
);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub time_ms: u64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsResponse {
    pub track_id: String,
    pub synced: Vec<LyricLine>,
    pub plain: Option<String>,
    pub source: String,
    pub instrumental: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct LrcLibRecord {
    synced_lyrics: Option<String>,
    plain_lyrics: Option<String>,
    instrumental: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LyricsRequest {
    track_id: String,
    title: String,
    artist: String,
    album: Option<String>,
    #[serde(default)]
    duration_sec: f64,
}

/// Recently used lyrics, oldest first.
#[derive(Default)]
pub struct Lyrics(Mutex<(HashMap<String, LyricsResponse>, VecDeque<String>)>);

impl Lyrics {
    fn get(&self, id: &str) -> Option<LyricsResponse> {
        let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let hit = g.0.get(id).cloned()?;
        g.1.retain(|k| k != id);
        g.1.push_back(id.to_owned());
        Some(hit)
    }

    fn put(&self, res: &LyricsResponse) {
        let mut g = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let id = res.track_id.clone();
        g.1.retain(|k| k != &id);
        g.1.push_back(id.clone());
        g.0.insert(id, res.clone());
        while g.1.len() > MEM_LIMIT {
            if let Some(old) = g.1.pop_front() {
                g.0.remove(&old);
            }
        }
    }
}

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder().user_agent(USER_AGENT).timeout(Duration::from_secs(8)).build().expect("http client")
    })
}

fn cache_file(app: &AppHandle, track_id: &str) -> Option<PathBuf> {
    let safe: String = track_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
    if safe.is_empty() {
        return None;
    }
    let dir = app.path().app_data_dir().ok()?.join("lyrics-cache");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join(format!("{safe}.json")))
}

async fn query_get(title: &str, artist: &str, album: Option<&str>, duration: f64) -> Option<LrcLibRecord> {
    let mut params = vec![("track_name", title.to_owned()), ("artist_name", artist.to_owned())];
    if let Some(a) = album.map(str::trim).filter(|a| !a.is_empty()) {
        params.push(("album_name", a.to_owned()));
    }
    if duration > 5.0 {
        params.push(("duration", (duration.round() as u64).to_string()));
    }
    let res = client().get("https://lrclib.net/api/get").query(&params).send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    res.json().await.ok()
}

async fn query_search(title: &str, artist: &str) -> Option<LrcLibRecord> {
    let q = format!("{artist} {title}").trim().to_owned();
    let res = client().get("https://lrclib.net/api/search").query(&[("q", q)]).send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let mut list: Vec<LrcLibRecord> = res.json().await.ok()?;
    let pos = list.iter().position(|r| r.synced_lyrics.as_deref().is_some_and(|s| !s.is_empty())).unwrap_or(0);
    (!list.is_empty()).then(|| list.swap_remove(pos))
}

#[tauri::command]
pub async fn lyrics_fetch(app: AppHandle, cache: State<'_, Lyrics>, payload: LyricsRequest) -> Result<LyricsResponse, String> {
    if let Some(hit) = cache.get(&payload.track_id) {
        return Ok(hit);
    }
    let disk = cache_file(&app, &payload.track_id);
    if let Some(saved) = disk.as_ref().and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice::<LyricsResponse>(&b).ok()) {
        cache.put(&saved);
        return Ok(saved);
    }

    let title = clean_title(&payload.title);
    let artist = payload.artist.split([',', '&', '•', '·']).next().map(str::trim).filter(|a| !a.is_empty()).unwrap_or(&payload.artist);
    let record = match query_get(&title, artist, payload.album.as_deref(), payload.duration_sec).await {
        Some(r) => Some(r),
        None => query_search(&title, artist).await,
    };
    let record = record.unwrap_or_default();
    let res = LyricsResponse {
        track_id: payload.track_id,
        synced: record.synced_lyrics.as_deref().map(parse_lrc).unwrap_or_default(),
        plain: record.plain_lyrics.filter(|p| !p.is_empty()),
        source: "LRCLIB".into(),
        instrumental: record.instrumental,
    };
    // Cache only what was found: a miss may succeed later (LRCLIB grows).
    if !res.synced.is_empty() || res.plain.is_some() || res.instrumental {
        cache.put(&res);
        if let (Some(p), Ok(json)) = (disk, serde_json::to_vec(&res)) {
            tauri::async_runtime::spawn_blocking(move || {
                let _ = std::fs::write(&p, json);
                if let Some(dir) = p.parent() {
                    prune_disk_cache(dir, DISK_LIMIT);
                }
            });
        }
    }
    Ok(res)
}

/// Keep at most `limit` cached lyrics files: delete the least recently written.
fn prune_disk_cache(dir: &std::path::Path, limit: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .map(|e| (e.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH), e.path()))
        .collect();
    if files.len() <= limit {
        return;
    }
    files.sort_by_key(|(t, _)| *t);
    let extra = files.len() - limit;
    for (_, path) in files.into_iter().take(extra) {
        let _ = std::fs::remove_file(path);
    }
}

/// Drop "(Official Video)", "[Lyrics]", "(feat. …)" and the like: LRCLIB knows the plain title.
pub fn clean_title(raw: &str) -> String {
    const TAGS: [&str; 8] = ["official", "lyric", "audio", "video", "hd", "4k", "feat.", "ft."];
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(open) = rest.find(['(', '[']) {
        let (before, from) = rest.split_at(open);
        let inner_start = &from[1..];
        let close = inner_start.find([')', ']']);
        let tagged = {
            let inner = inner_start.trim_start().to_lowercase();
            TAGS.iter().any(|t| inner.starts_with(t))
        };
        match close {
            Some(c) if tagged => {
                out.push_str(before.trim_end());
                rest = &inner_start[c + 1..];
            }
            _ => {
                out.push_str(before);
                out.push_str(&from[..1]);
                rest = inner_start;
            }
        }
    }
    out.push_str(rest);
    out.trim().to_owned()
}

/// `[mm:ss.xx]` LRC lines (several stamps per line allowed), sorted by time.
pub fn parse_lrc(raw: &str) -> Vec<LyricLine> {
    let mut lines = Vec::new();
    for row in raw.lines() {
        let mut stamps = Vec::new();
        let mut text = String::new();
        let mut rest = row;
        while let Some(open) = rest.find('[') {
            text.push_str(&rest[..open]);
            let after = &rest[open + 1..];
            match after.find(']').and_then(|c| parse_stamp(&after[..c]).map(|ms| (c, ms))) {
                Some((c, ms)) => {
                    stamps.push(ms);
                    rest = &after[c + 1..];
                }
                None => {
                    text.push('[');
                    rest = after;
                }
            }
        }
        text.push_str(rest);
        let text = text.trim();
        lines.extend(stamps.into_iter().map(|time_ms| LyricLine { time_ms, text: text.to_owned() }));
    }
    lines.sort_by_key(|l| l.time_ms);
    lines
}

/// "m:ss", "mm:ss.x", "mm:ss.xx" or "mm:ss.xxx" in milliseconds.
fn parse_stamp(s: &str) -> Option<u64> {
    let (min, sec_frac) = s.split_once(':')?;
    let (sec, frac) = sec_frac.split_once('.').unwrap_or((sec_frac, ""));
    let digits = |x: &str, lo: usize, hi: usize| (lo..=hi).contains(&x.len()) && x.bytes().all(|b| b.is_ascii_digit());
    if !digits(min, 1, 2) || !digits(sec, 2, 2) || !(frac.is_empty() || digits(frac, 1, 3)) {
        return None;
    }
    let ms = match frac.len() {
        0 => 0,
        1 => frac.parse::<u64>().ok()? * 100,
        2 => frac.parse::<u64>().ok()? * 10,
        _ => frac.parse::<u64>().ok()?,
    };
    Some(min.parse::<u64>().ok()? * 60_000 + sec.parse::<u64>().ok()? * 1000 + ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lrc_lines_with_repeated_stamps_are_sorted() {
        let raw = "[ti:Song]\n[00:12.5]Second\n[00:01.00][00:30.123]Chorus\r\n[1:02]Late\nno stamp";
        let got = parse_lrc(raw);
        let want = [(1000, "Chorus"), (12500, "Second"), (30123, "Chorus"), (62000, "Late")];
        assert_eq!(got.len(), want.len());
        for (l, (t, s)) in got.iter().zip(want) {
            assert_eq!((l.time_ms, l.text.as_str()), (t, s));
        }
    }

    #[test]
    fn empty_lines_keep_their_time() {
        let got = parse_lrc("[00:05.00]\n[00:06.00] hi ");
        assert_eq!(got[0], LyricLine { time_ms: 5000, text: String::new() });
        assert_eq!(got[1].text, "hi");
    }

    #[test]
    fn title_tags_are_removed() {
        assert_eq!(clean_title("Never Gonna Give You Up (Official Video)"), "Never Gonna Give You Up");
        assert_eq!(clean_title("Song [Lyric Video] (feat. Someone)"), "Song");
        assert_eq!(clean_title("Get Lucky (Radio Edit - feat. Pharrell)"), "Get Lucky (Radio Edit - feat. Pharrell)");
        assert_eq!(clean_title("Song (Remix) (HD)"), "Song (Remix)");
        assert_eq!(clean_title("Plain"), "Plain");
    }

    #[test]
    fn memory_cache_keeps_the_last_150() {
        let c = Lyrics::default();
        for i in 0..160 {
            c.put(&LyricsResponse { track_id: format!("t{i}"), synced: vec![], plain: None, source: "LRCLIB".into(), instrumental: false });
        }
        assert!(c.get("t0").is_none());
        assert!(c.get("t159").is_some());
        assert_eq!(c.0.lock().unwrap().0.len(), MEM_LIMIT);
    }
}
