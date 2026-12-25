//! Parsers for playlist / liked-songs exports. Port of electron/importParsers.ts.
//!
//! Supported inputs:
//!  - Spotify account data export: YourLibrary.json, Playlist*.json
//!  - Exportify / generic CSV (comma, semicolon or tab separated, any column order)
//!  - Generic JSON arrays of { title|name|track, artist|artists }
//!  - M3U / M3U8 playlists
//!  - Plain text, one song per line: "Artist - Title", "Artist — Title", "Artist: Title", "1. Artist - Title 3:45"

use super::{ImportedCollection, ImportedTrack};
use regex::Regex;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::LazyLock;

const MAX_TRACKS: usize = 10_000;

macro_rules! re {
    ($name:ident, $pat:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pat).expect($pat));
    };
}

re!(EXT_RE, r"\.[^.]+$");
re!(M3U_HEAD, r"(?i)^#EXTM3U");
re!(M3U_NAME, r"(?i)\.m3u8?$");
re!(CSV_NAME, r"(?i)\.csv$");
re!(LIKES_NAME, r"(?i)liked|likes|favorite|избран|нрав|yourlibrary");
re!(CSV_TITLE_HINT, r"(?i)(track|title|song|name|название|трек)");
re!(CSV_ARTIST_HINT, r"(?i)(artist|исполнитель|артист)");
re!(EXTINF, r"(?i)^#EXTINF:\s*(-?[0-9]+)[^,]*,(.*)$");
re!(MEDIA_EXT, r"(?i)\.[a-z0-9]{2,4}$");
re!(NUMBERING, r"^\s*[0-9]{1,4}[.)]\s+");
re!(BULLET, r"^[-*•]\s+");
re!(TRAILING_CLOCK, r"[\s(\[]((?:[0-9]{1,2}:)?[0-9]{1,2}:[0-9]{2})[\])]?\s*$");
re!(DASH_SPLIT, r"^(.+?)\s+[-–—]\s+(.+)$");
re!(COLON_SPLIT, r"^([^:]{2,}):\s+(.+)$");

pub fn parse_import_file(content: &str, file_name: &str) -> Vec<ImportedCollection> {
    let text = content.strip_prefix('\u{feff}').unwrap_or(content);
    let base = EXT_RE.replace(file_name, "").trim().to_string();
    let base = if base.is_empty() { "Import".to_string() } else { base };
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        if let Some(cols) = parse_json(trimmed, &base) {
            return cols;
        }
    }
    if M3U_HEAD.is_match(trimmed) || M3U_NAME.is_match(file_name) {
        return single(&base, parse_m3u(trimmed));
    }
    if CSV_NAME.is_match(file_name) || looks_like_csv(trimmed) {
        let rows = parse_csv_tracks(trimmed);
        if !rows.is_empty() {
            return single(&base, rows);
        }
    }
    single(&base, parse_text_list(trimmed))
}

fn single(name: &str, tracks: Vec<ImportedTrack>) -> Vec<ImportedCollection> {
    if tracks.is_empty() {
        return Vec::new();
    }
    let mut tracks = dedupe(tracks);
    tracks.truncate(MAX_TRACKS);
    vec![ImportedCollection {
        id: format!("file:{name}"),
        service: "file".into(),
        kind: if LIKES_NAME.is_match(name) { "likes" } else { "playlist" }.into(),
        name: name.to_string(),
        tracks,
        truncated_note: None,
    }]
}

// ───────────── JSON ─────────────

/// First present, non-null value (JavaScript `a ?? b ?? c`).
fn first<'a>(vals: impl IntoIterator<Item = Option<&'a Value>>) -> Option<&'a Value> {
    vals.into_iter().flatten().find(|v| !v.is_null())
}

/// JavaScript `Number(x)` for the values exports use; NaN and 0 become None.
fn number(v: Option<&Value>) -> Option<f64> {
    let n = match v? {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => s.trim().parse().ok()?,
        _ => return None,
    };
    (n.is_finite() && n != 0.0).then_some(n)
}

fn parse_json(text: &str, base: &str) -> Option<Vec<ImportedCollection>> {
    let data: Value = serde_json::from_str(text).ok()?;
    let mut out = Vec::new();

    // Spotify "YourLibrary.json": { tracks: [{ artist, album, track, uri }] }
    if let Some(list) = data.get("tracks").and_then(Value::as_array) {
        let shaped = list.iter().any(|t| t.get("track").is_some() && t.get("artist").is_some());
        if shaped {
            let tracks: Vec<_> = list.iter().filter_map(|t| mk(t.get("track"), t.get("artist"), t.get("album"), None)).collect();
            if !tracks.is_empty() {
                out.push(ImportedCollection {
                    id: "file:spotify-likes".into(),
                    service: "file".into(),
                    kind: "likes".into(),
                    name: "Spotify — Liked Songs".into(),
                    tracks: dedupe(tracks),
                    truncated_note: None,
                });
            }
        }
    }

    // Spotify "Playlist1.json": { playlists: [{ name, items: [{ track: { trackName, artistName, albumName } }] }] }
    if let Some(pls) = data.get("playlists").and_then(Value::as_array) {
        for (idx, pl) in pls.iter().enumerate() {
            let items = pl.get("items").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
            let tracks: Vec<_> = items
                .iter()
                .filter_map(|it| {
                    let t = it.get("track").filter(|v| truthy(v)).unwrap_or(it);
                    mk(
                        first([t.get("trackName"), t.get("title"), t.get("name")]),
                        first([t.get("artistName"), t.get("artist")]),
                        first([t.get("albumName"), t.get("album")]),
                        None,
                    )
                })
                .collect();
            if !tracks.is_empty() {
                let name = pl.get("name").filter(|v| truthy(v)).map(js_string).unwrap_or_else(|| format!("{base} {}", idx + 1));
                out.push(ImportedCollection {
                    id: format!("file:playlist:{idx}"),
                    service: "file".into(),
                    kind: "playlist".into(),
                    name,
                    tracks: dedupe(tracks),
                    truncated_note: None,
                });
            }
        }
    }

    if !out.is_empty() {
        return Some(out);
    }

    // Generic: array of track-like objects, or { tracks|items|songs: [...] }
    let arr = data
        .as_array()
        .or_else(|| data.get("tracks").and_then(Value::as_array))
        .or_else(|| data.get("items").and_then(Value::as_array))
        .or_else(|| data.get("songs").and_then(Value::as_array))?;
    let tracks = arr
        .iter()
        .filter_map(|raw| {
            let t = match raw.get("track") {
                Some(inner) if inner.is_object() => inner,
                _ => raw,
            };
            if let Some(s) = t.as_str() {
                return parse_line(s);
            }
            let artists_joined;
            let artist = match t.get("artists").and_then(Value::as_array) {
                Some(list) => {
                    artists_joined = Value::String(
                        list.iter()
                            .filter_map(|a| a.as_str().map(str::to_string).or_else(|| a.get("name").filter(|n| truthy(n)).map(js_string)))
                            .filter(|s| !s.is_empty())
                            .collect::<Vec<_>>()
                            .join(", "),
                    );
                    Some(&artists_joined)
                }
                None => first([t.get("artist"), t.get("artistName"), t.get("author"), t.get("user").and_then(|u| u.get("username"))]),
            };
            let dur_ms = number(first([t.get("duration_ms"), t.get("durationMs")])).unwrap_or(0.0);
            let dur = if dur_ms > 1000.0 { Some(dur_ms / 1000.0) } else { number(first([t.get("durationSec"), t.get("duration")])) };
            mk(
                first([t.get("title"), t.get("name"), t.get("trackName"), t.get("track")]),
                artist,
                first([t.get("album").and_then(|a| a.get("name")), t.get("album"), t.get("albumName")]),
                dur,
            )
        })
        .collect();
    Some(single(base, tracks))
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

// ───────────── CSV ─────────────

fn looks_like_csv(text: &str) -> bool {
    let first_line = text.lines().next().unwrap_or("");
    CSV_TITLE_HINT.is_match(first_line)
        && CSV_ARTIST_HINT.is_match(first_line)
        && first_line.contains([',', ';', '\t'])
}

/// RFC 4180-ish CSV reader with quoted fields and auto-detected delimiter.
pub fn parse_csv(text: &str) -> Vec<Vec<String>> {
    let first_line = text.split(['\r', '\n']).next().unwrap_or("");
    // Most frequent of , ; tab in the first line; ties keep this order (stable sort in JS).
    let delim = [',', ';', '\t']
        .into_iter()
        .map(|d| (d, first_line.matches(d).count()))
        .fold((',', 0usize), |best, cur| if cur.1 > best.1 { cur } else { best })
        .0;
    let chars: Vec<char> = text.chars().collect();
    let mut rows = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if in_quotes {
            if ch == '"' {
                if chars.get(i + 1) == Some(&'"') {
                    field.push('"');
                    i += 1;
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(ch);
            }
        } else if ch == '"' {
            in_quotes = true;
        } else if ch == delim {
            row.push(std::mem::take(&mut field));
        } else if ch == '\n' || ch == '\r' {
            if ch == '\r' && chars.get(i + 1) == Some(&'\n') {
                i += 1;
            }
            row.push(std::mem::take(&mut field));
            rows.push(std::mem::take(&mut row));
        } else {
            field.push(ch);
        }
        i += 1;
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows.into_iter().filter(|r| r.iter().any(|c| !c.trim().is_empty())).collect()
}

pub fn parse_csv_tracks(text: &str) -> Vec<ImportedTrack> {
    let rows = parse_csv(text);
    if rows.len() < 2 {
        return Vec::new();
    }
    let header: Vec<String> = rows[0].iter().map(|h| h.trim().to_lowercase()).collect();
    let find = |patterns: &[&str]| -> Option<usize> {
        let res: Vec<Regex> = patterns.iter().map(|p| Regex::new(p).expect("csv header pattern")).collect();
        header.iter().position(|h| res.iter().any(|r| r.is_match(h)))
    };
    let title_idx = find(&[r"^track name$", r"^(track|song)?\s*title$", r"^title$", r"^name$", r"^track$", r"^song$", r"название|трек"]);
    let artist_idx = find(&[r"^artist name\(s\)$", r"^artists?( name)?$", r"исполнител|артист"]);
    let album_idx = find(&[r"^album name$", r"^album$", r"альбом"]);
    let dur_idx = find(&[r"duration \(ms\)", r"^duration$", r"^length$", r"длительн"]);
    let (Some(ti), Some(ai)) = (title_idx, artist_idx) else { return Vec::new() };
    let ms_column = dur_idx.is_some_and(|d| header[d].contains("ms"));

    rows[1..]
        .iter()
        .filter_map(|r| {
            let cell = |i: usize| r.get(i).map(String::as_str).unwrap_or("");
            let raw_dur = dur_idx.map(|d| cell(d).trim()).unwrap_or("");
            let mut dur = None;
            if !raw_dur.is_empty() {
                dur = if raw_dur.contains(':') { parse_clock(raw_dur) } else { raw_dur.parse::<f64>().ok().filter(|n| *n != 0.0) };
                if let (Some(d), true) = (dur, ms_column) {
                    dur = Some(d / 1000.0);
                }
            }
            // Exportify joins multiple artists with ","; keep them, the matcher handles lists
            mk_str(cell(ti), cell(ai), album_idx.map(cell), dur)
        })
        .collect()
}

// ───────────── M3U ─────────────

pub fn parse_m3u(text: &str) -> Vec<ImportedTrack> {
    let mut out = Vec::new();
    let mut pending: Option<(Option<f64>, String)> = None;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(c) = EXTINF.captures(line) {
            let d: f64 = c[1].parse().unwrap_or(0.0);
            pending = Some(((d > 0.0).then_some(d), c[2].trim().to_string()));
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        // Path or URL line: prefer the #EXTINF label, else the file name
        let label = match &pending {
            Some((_, l)) if !l.is_empty() => l.clone(),
            _ => {
                let file = line.rsplit(['\\', '/']).next().unwrap_or("");
                MEDIA_EXT.replace(&percent_decode(file), "").into_owned()
            }
        };
        if let Some(mut t) = parse_line(&label) {
            if let Some(d) = pending.as_ref().and_then(|p| p.0) {
                t.duration_sec = Some(d.round() as u32);
            }
            out.push(t);
        }
        pending = None;
    }
    out
}

// ───────────── plain text ─────────────

pub fn parse_text_list(text: &str) -> Vec<ImportedTrack> {
    text.lines().filter_map(parse_line).collect()
}

/// One human-written line as artist/title; None for blank and comment lines.
pub fn parse_line(raw: &str) -> Option<ImportedTrack> {
    let line = raw.trim();
    if line.is_empty() || line.starts_with('#') || line.starts_with("//") {
        return None;
    }
    let line = NUMBERING.replace(line, "");
    let mut line = BULLET.replace(&line, "").into_owned();

    let mut dur = None;
    if let Some(m) = TRAILING_CLOCK.captures(&line) {
        dur = parse_clock(&m[1]);
        let start = m.get(0).map(|g| g.start()).unwrap_or(line.len());
        line = line[..start].trim().to_string();
    }

    if line.contains('\t') {
        let mut parts = line.split('\t');
        let a = parts.next().unwrap_or("");
        let b = parts.next().unwrap_or("");
        return mk_str(b, a, None, dur);
    }
    // "Artist - Title" with any dash surrounded by spaces (first separator wins)
    if let Some(c) = DASH_SPLIT.captures(&line) {
        return mk_str(&c[2], &c[1], None, dur);
    }
    // (No "Title by Artist" rule: it would split titles like "Stand by Me".)
    if let Some(c) = COLON_SPLIT.captures(&line) {
        return mk_str(&c[2], &c[1], None, dur);
    }
    // Title only: still searchable
    mk_str(&line, "", None, dur)
}

// ───────────── helpers ─────────────

pub fn parse_clock(value: &str) -> Option<f64> {
    let mut acc = 0.0;
    for part in value.trim().split(':') {
        let n: f64 = if part.trim().is_empty() { 0.0 } else { part.trim().parse().ok()? };
        acc = acc * 60.0 + n;
    }
    (acc != 0.0).then_some(acc)
}

fn mk(title: Option<&Value>, artist: Option<&Value>, album: Option<&Value>, dur: Option<f64>) -> Option<ImportedTrack> {
    fn s(v: Option<&Value>) -> Option<&str> {
        v.and_then(Value::as_str)
    }
    mk_str(s(title)?, s(artist).unwrap_or(""), s(album), dur)
}

pub(super) fn mk_str(title: &str, artist: &str, album: Option<&str>, dur: Option<f64>) -> Option<ImportedTrack> {
    let title = title.trim();
    if title.is_empty() {
        return None;
    }
    Some(ImportedTrack {
        title: title.to_string(),
        artist: artist.trim().to_string(),
        album: album.map(str::trim).filter(|a| !a.is_empty()).map(str::to_string),
        duration_sec: dur.filter(|d| d.is_finite() && *d > 0.0).map(|d| d.round() as u32),
    })
}

fn dedupe(tracks: Vec<ImportedTrack>) -> Vec<ImportedTrack> {
    let mut seen = HashSet::new();
    tracks.into_iter().filter(|t| seen.insert(format!("{}\0{}", t.artist.to_lowercase(), t.title.to_lowercase()))).collect()
}

/// `decodeURIComponent`, or the input unchanged when it is not valid percent-encoded UTF-8.
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok());
            match hex {
                Some(b) => {
                    out.push(b);
                    i += 3;
                    continue;
                }
                None => return s.to_string(),
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}
