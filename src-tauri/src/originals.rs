//! The uncensored version of a song. Two kinds of censorship, found differently:
//! - a "clean" release next to the explicit one: YouTube Music marks the explicit one, so it is
//!   swapped in automatically (`yt_explicit`);
//! - an old song whose words were cut later (Russian releases since 2025). The label changes the
//!   sound of the same track and nothing in its data shows it, so the user asks for it
//!   (`yt_original`). What listeners uploaded before that still has the original sound.

use crate::import::matcher::{normalize, primary_artist, score_candidate, split_artists, translit};
use crate::import::ImportedTrack;
use crate::innertube::{parse::Track, Api, SONGS_FILTER, VIDEOS_FILTER};
use tauri::AppHandle;

/// The explicit release must be the same recording, not a remix or another edit.
const SAME_SONG: f64 = 0.85;
const SAME_LENGTH_SEC: u32 = 5;
/// Uploads often lack the silence at the ends.
const UPLOAD_LENGTH_SEC: u32 = 8;
/// Uploads from before this day are older than the cuts.
const BEFORE_CUTS: &str = "2025-01-01";
/// How many uploads to ask the upload date of.
const MAX_CHECKED: usize = 6;

/// In an upload's title: not the original recording.
const OTHER_VERSION: [&str; 28] = [
    "phonk", "snippet", "live", "remix", "ремикс", "cover", "кавер", "karaoke", "караоке", "instrumental", "минус", "acoustic", "sped up",
    "speed up", "slowed", "nightcore", "8d", "reverb", "bass boosted", "bassboosted", "mashup", "мэшап", "пародия",
    "reaction", "реакция", "clean", "без мата", "без матов",
];
const SAYS_UNCENSORED: [&str; 3] = ["без цензуры", "uncensored", "explicit version"];

/// Lowercase words. Unlike `normalize`, keeps what follows "feat.": uploads are often named
/// "Artist feat. Artist - Title".
fn words(text: &str) -> String {
    let text = text.to_lowercase().replace('ё', "е");
    text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

fn has(text: &str, phrase: &str) -> bool {
    format!(" {text} ").contains(&format!(" {phrase} "))
}

/// The song's name without "(feat. …)" and words masked with asterisks.
fn plain_title(title: &str) -> String {
    let cut = title.to_lowercase();
    let cut = ["(feat", "(ft", "[feat", "(prod", "[prod"].iter().filter_map(|m| cut.find(m)).min().map_or(cut.as_str(), |i| &cut[..i]).to_string();
    normalize(&cut.split_whitespace().filter(|w| !w.contains('*')).collect::<Vec<_>>().join(" "))
}

fn explicit_release<'a>(track: &ImportedTrack, id: &str, songs: &'a [Track]) -> Option<&'a Track> {
    if songs.iter().any(|s| s.id == id && s.explicit) {
        return None; // it is the explicit one already
    }
    let length = track.duration_sec.filter(|d| *d > 0)?;
    songs
        .iter()
        .filter(|s| s.explicit && s.id != id && s.duration_sec.abs_diff(length) <= SAME_LENGTH_SEC)
        .map(|s| (s, score_candidate(track, s)))
        .filter(|(_, score)| *score >= SAME_SONG)
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(s, _)| s)
}

/// Uploads that look like this very recording, best first. An upload is named "Artist - Title"
/// by a channel with any name, so both are looked for in all of its text.
fn uploads<'a>(track: &ImportedTrack, id: &str, videos: &'a [Track]) -> Vec<&'a Track> {
    // In Latin letters: the same song is "ЧП" and "ChP", "КаZантип" and "KaZантип".
    let title = translit(&plain_title(&track.title));
    let artist = split_artists(&track.artist).first().map(|a| translit(&normalize(a))).unwrap_or_default();
    let Some(length) = track.duration_sec.filter(|d| *d > 0) else { return Vec::new() };
    if title.is_empty() || artist.is_empty() {
        return Vec::new();
    }
    let source = words(&track.title);
    let mut found: Vec<(&Track, (bool, u32))> = videos
        .iter()
        .filter(|v| v.id != id && v.duration_sec.abs_diff(length) <= UPLOAD_LENGTH_SEC)
        .filter_map(|v| {
            let name = words(&v.title);
            let latin = translit(&name);
            let all = format!("{latin} {}", translit(&words(&v.artist)));
            let all_in = |needle: &str, hay: &str| needle.split(' ').all(|w| has(hay, w));
            let other = OTHER_VERSION.iter().any(|m| has(&name, m) && !has(&source, m));
            (all_in(&title, &latin) && all_in(&artist, &all) && !other)
                .then(|| (v, (!SAYS_UNCENSORED.iter().any(|m| has(&name, m)), v.duration_sec.abs_diff(length))))
        })
        .collect();
    found.sort_by_key(|(_, rank)| *rank);
    found.into_iter().map(|(v, _)| v).collect()
}

fn source(track: &Track) -> ImportedTrack {
    ImportedTrack {
        title: track.title.clone(),
        artist: track.artist.clone(),
        album: track.album.clone(),
        duration_sec: Some(track.duration_sec),
    }
}

async fn find_explicit(api: &Api, track: &Track) -> Result<Option<Track>, String> {
    let query = format!("{} {}", primary_artist(&track.artist), track.title);
    let songs = api.search_filtered(&query, SONGS_FILTER).await?;
    Ok(explicit_release(&source(track), &track.id, &songs).cloned())
}

async fn find_original(api: &Api, track: &Track) -> Result<Option<Track>, String> {
    if let Ok(Some(found)) = find_explicit(api, track).await {
        return Ok(Some(found));
    }
    let query = format!("{} {}", primary_artist(&track.artist), plain_title(&track.title));
    let videos = api.search_filtered(&query, VIDEOS_FILTER).await?;
    for v in uploads(&source(track), &track.id, &videos).into_iter().take(MAX_CHECKED) {
        let name = words(&v.title);
        if SAYS_UNCENSORED.iter().any(|m| has(&name, m)) {
            return Ok(Some(v.clone()));
        }
        // Only a listener's upload: the label can change the sound of its own videos.
        if let Ok(Some(info)) = api.video_info(&v.id).await {
            if info.by_listener && info.uploaded.as_str() < BEFORE_CUTS {
                return Ok(Some(v.clone()));
            }
        }
    }
    Ok(None)
}

/// The explicit release of a song that has a clean one.
#[tauri::command]
pub async fn yt_explicit(app: AppHandle, language: String, track: Track) -> Result<Option<Track>, String> {
    find_explicit(&Api::new(&app, &language), &track).await
}

/// The explicit release, or else an upload older than the cuts.
#[tauri::command]
pub async fn yt_original(app: AppHandle, language: String, track: Track) -> Result<Option<Track>, String> {
    find_original(&Api::new(&app, &language), &track).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(id: &str, title: &str, artist: &str, duration_sec: u32, explicit: bool) -> Track {
        Track { id: id.into(), title: title.into(), artist: artist.into(), duration_sec, explicit, ..Default::default() }
    }

    #[test]
    fn swaps_a_clean_release_only_for_the_same_song() {
        let clean = t("c", "WAP (feat. Megan Thee Stallion)", "Cardi B", 188, false);
        let songs = [
            clean.clone(),
            t("e", "WAP (feat. Megan Thee Stallion)", "Cardi B", 188, true),
            t("r", "WAP (Remix)", "Cardi B", 188, true),
            t("o", "Money", "Cardi B", 187, true),
        ];
        assert_eq!(explicit_release(&source(&clean), "c", &songs).map(|s| s.id.as_str()), Some("e"));
        assert!(explicit_release(&source(&songs[1]), "e", &songs).is_none(), "already explicit");
        assert!(explicit_release(&source(&clean), "c", &songs[2..]).is_none(), "only other songs");
        let long = t("l", "WAP (feat. Megan Thee Stallion)", "Cardi B", 240, true);
        assert!(explicit_release(&source(&clean), "c", &[long]).is_none(), "another edit");
    }

    #[test]
    fn finds_uploads_of_a_renamed_song() {
        let cut = t("x", "Хата (feat. ATL)", "Yanix", 203, true);
        let videos = [
            t("rmx", "Yanix - Трэп хата (Remix)", "someone", 203, false),
            t("slow", "Yanix - Трэп хата slowed", "someone", 204, false),
            t("other", "Yanix - Boy", "someone", 203, false),
            t("cover", "Трэп хата", "someone", 203, false),
            t("far", "Yanix – Трэп Хата", "All Noise", 230, false),
            t("ok2", "Yanix feat. ATL - Трэп хата", "someone", 201, false),
            t("ok1", "Yanix – Трэп Хата feat ATL", "All Noise", 202, false),
            t("best", "Yanix - Трэп хата (без цензуры)", "someone", 206, false),
        ];
        let ids: Vec<_> = uploads(&source(&cut), "x", &videos).iter().map(|v| v.id.as_str()).collect();
        assert_eq!(ids, ["best", "ok1", "ok2"]);
    }

    #[test]
    fn masked_words_are_left_out() {
        assert_eq!(plain_title("О***** круг (feat. X)"), "круг");
        let all_masked = t("x", "О*****", "Платина", 180, true);
        assert!(uploads(&source(&all_masked), "x", &[t("v", "Платина - Опиаты", "a", 180, false)]).is_empty());
    }

    /// Real searches: `cargo test --lib live_search -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs the network"]
    fn live_search() {
        let songs = [
            t("Y3SKjM_2M5k", "WAP (feat. Megan Thee Stallion)", "Cardi B", 188, false),
            t("Y3kheqFGX8U", "Хата (feat. ATL)", "Yanix", 208, true),
            t("kCV97iRL92s", "ChP", "Баста и Гуф", 316, true),
            t("SUalcxQfM7A", "Холод", "OG Buda", 203, true),
            t("ETGDhLxIzuA", "КаZантип [prod. by VisaGangBeatz] (feat. blago white)", "SODA LUV", 208, true),
        ];
        let api = Api::anonymous();
        let found: Vec<_> = songs.iter().map(|s| tauri::async_runtime::block_on(find_original(&api, s)).unwrap()).collect();
        for (s, f) in songs.iter().zip(&found) {
            println!("{} - {} => {:?}", s.artist, s.title, f.as_ref().map(|f| (&f.id, &f.title, f.duration_sec)));
        }
        assert!(found.iter().all(Option::is_some));
    }
}
