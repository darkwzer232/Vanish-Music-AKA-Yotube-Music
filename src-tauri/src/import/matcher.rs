//! Finds the YouTube Music equivalent of a song from another service.
//! Port of electron/importMatcher.ts: scoring is pure, the search is passed in.

use super::{ImportedTrack, MatchedTrack};
use crate::innertube::parse::Track;
use regex::Regex;
use std::collections::HashSet;
use std::future::Future;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

pub const MATCH_THRESHOLD: f64 = 0.72;
pub const WEAK_THRESHOLD: f64 = 0.5;

/// A candidate carrying one of these that the source lacks is probably another recording.
const VERSION_MARKERS: [&str; 14] = [
    "live", "remix", "cover", "karaoke", "instrumental", "acoustic", "sped up", "slowed", "nightcore", "8d", "reverb",
    "remake", "демо", "минус",
];

/// Noise that differs between services for the same recording.
static NOISE: LazyLock<[Regex; 6]> = LazyLock::new(|| {
    [
        r"(?i)\((?:official|lyric|lyrics|audio|video|music video|visualizer|hd|hq|4k|explicit|clean)[^)]*\)",
        r"(?i)\[(?:official|lyric|lyrics|audio|video|music video|visualizer|hd|hq|4k|explicit|clean)[^\]]*\]",
        r"(?i)[(\[](?:[0-9]{4}\s+)?remaster(?:ed)?(?:\s+[0-9]{4})?(?:\s+version)?[)\]]",
        r"(?i)\s-\s(?:[0-9]{4}\s+)?remaster(?:ed)?(?:\s+[0-9]{4})?(?:\s+version)?$",
        r"(?i)[(\[](?:feat|ft|featuring|при уч|при участии)\.?\s[^)\]]*[)\]]",
        r"(?i)\s(?:feat|ft|featuring)\.?\s.*$",
    ]
    .map(|p| Regex::new(p).expect(p))
});
static NON_WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\p{L}\p{N}]+").expect("non-word"));
static ARTIST_SPLIT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*(?:,|&|\band\b|\bx\b|\bfeat\.?|\bft\.?|\bfeaturing\b|;|/|\bи\b)\s*").expect("artist split")
});
static PRIMARY_SPLIT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s*(?:,|&|;|\bfeat\.?|\bft\.?)\s*").expect("primary split"));

pub fn normalize(text: &str) -> String {
    let mut s = text.to_lowercase();
    for p in NOISE.iter() {
        s = p.replace_all(&s, " ").into_owned();
    }
    // Accents go (é -> e); Cyrillic stays, ё counts as е.
    let s: String = s.nfkd().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).collect();
    let s = s.replace('ё', "е").replace('&', " and ");
    NON_WORD.replace_all(&s, " ").trim().to_string()
}

/// Cyrillic (Russian / Ukrainian / Belarusian) to Latin, so "Кино" and "Kino" compare equal.
pub fn translit(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        let r = match c {
            'а' => "a", 'б' => "b", 'в' => "v", 'г' => "g", 'ґ' => "g", 'д' => "d", 'е' => "e", 'є' => "ye",
            'ж' => "zh", 'з' => "z", 'и' => "i", 'і' => "i", 'ї' => "yi", 'й' => "y", 'к' => "k", 'л' => "l",
            'м' => "m", 'н' => "n", 'о' => "o", 'п' => "p", 'р' => "r", 'с' => "s", 'т' => "t", 'у' => "u",
            'ў' => "u", 'ф' => "f", 'х' => "kh", 'ц' => "ts", 'ч' => "ch", 'ш' => "sh", 'щ' => "shch",
            'ъ' | 'ь' => "", 'ы' => "y", 'э' => "e", 'ю' => "yu", 'я' => "ya",
            _ => {
                out.push(c);
                continue;
            }
        };
        out.push_str(r);
    }
    out
}

/// The form two names are compared in: normalized and in Latin letters. Common spellings of the
/// same sound ("kh"/"h", "ts"/"c") meet halfway.
fn compare_form(text: &str) -> String {
    translit(&normalize(text)).replace("kh", "h").replace("ts", "c").replace("yu", "u").replace("ya", "a")
}

fn has_cyrillic(text: &str) -> bool {
    text.chars().any(|c| ('\u{400}'..='\u{4ff}').contains(&c))
}

/// Sørensen–Dice over word tokens, with a bonus when one title contains the other.
pub fn title_similarity(a: &str, b: &str) -> f64 {
    let (na, nb) = (compare_form(a), compare_form(b));
    if na.is_empty() || nb.is_empty() {
        return 0.0;
    }
    if na == nb {
        return 1.0;
    }
    let ta: HashSet<&str> = na.split(' ').collect();
    let tb: HashSet<&str> = nb.split(' ').collect();
    let common = ta.intersection(&tb).count() as f64;
    let dice = 2.0 * common / (ta.len() + tb.len()) as f64;
    // "Song" vs "Song (Radio Edit)": one fully contains the other
    let contained = if na.contains(&nb) || nb.contains(&na) { 0.15 } else { 0.0 };
    (dice + contained).min(1.0)
}

pub fn split_artists(artist: &str) -> Vec<String> {
    ARTIST_SPLIT.split(artist).map(normalize).filter(|a| !a.is_empty()).collect()
}

fn artist_forms(artist: &str) -> Vec<String> {
    split_artists(artist).iter().map(|a| compare_form(a)).filter(|a| !a.is_empty()).collect()
}

/// 1 if any artist matches exactly, partial credit for shared words.
pub fn artist_similarity(source: &str, candidate: &str) -> f64 {
    let sa = artist_forms(source);
    let ca = artist_forms(candidate);
    if sa.is_empty() {
        return 0.5; // unknown artist: neutral
    }
    if ca.is_empty() {
        return 0.0;
    }
    if sa.iter().any(|a| ca.contains(a)) {
        return 1.0;
    }
    let sw: HashSet<&str> = sa.iter().flat_map(|a| a.split(' ')).collect();
    let shared = ca.iter().flat_map(|a| a.split(' ')).filter(|w| w.chars().count() > 1 && sw.contains(w)).count();
    if shared > 0 {
        (0.4 + shared as f64 * 0.2).min(0.8)
    } else {
        0.0
    }
}

pub fn duration_score(source: Option<u32>, candidate: u32) -> f64 {
    let Some(src) = source.filter(|s| *s > 0) else { return 0.5 };
    if candidate == 0 {
        return 0.5;
    }
    match src.abs_diff(candidate) {
        0..=3 => 1.0,
        4..=8 => 0.75,
        9..=20 => 0.35,
        _ => 0.0,
    }
}

pub fn score_candidate(source: &ImportedTrack, cand: &Track) -> f64 {
    let title = title_similarity(&source.title, &cand.title);
    let artist = artist_similarity(&source.artist, &cand.artist);
    let dur = duration_score(source.duration_sec, cand.duration_sec);
    let mut score = title * 0.55 + artist * 0.3 + dur * 0.15;

    // Same album name: almost certainly the same recording.
    if let (Some(a), Some(b)) = (source.album.as_deref(), cand.album.as_deref()) {
        let (a, b) = (compare_form(a), compare_form(b));
        if !a.is_empty() && a == b {
            score += 0.05;
        }
    }

    // Another version of the song, either way round: a live / remix / cover found for a studio
    // track, or the studio track found for a live / remix the source asked for.
    let src_text = format!(" {} ", normalize(&format!("{} {}", source.title, source.album.as_deref().unwrap_or(""))));
    let cand_text = format!(" {} {} ", normalize(&cand.title), normalize(cand.album.as_deref().unwrap_or("")));
    let src_title = format!(" {} ", normalize(&source.title));
    let cand_title = format!(" {} ", normalize(&cand.title));
    for marker in VERSION_MARKERS {
        let m = format!(" {marker} ");
        if cand_title.contains(&m) && !src_text.contains(&m) {
            score -= 0.15;
        } else if src_title.contains(&m) && !cand_text.contains(&m) {
            score -= 0.15;
        }
    }
    // A title match with the wrong artist is usually a different song with the same name
    if artist == 0.0 && !source.artist.is_empty() {
        score = score.min(0.55);
    }
    // Half a minute longer or shorter is another edit or another recording: never a sure match.
    if let Some(src) = source.duration_sec.filter(|d| *d > 0) {
        if cand.duration_sec > 0 && src.abs_diff(cand.duration_sec) > 30 {
            score = score.min(MATCH_THRESHOLD - 0.05);
        }
    }
    score.clamp(0.0, 1.0)
}

pub fn pick_best<'a>(source: &ImportedTrack, candidates: &'a [Track]) -> (Option<&'a Track>, f64) {
    let mut best = None;
    let mut best_score = 0.0;
    for c in candidates.iter().filter(|c| !c.id.is_empty()) {
        let s = score_candidate(source, c);
        if s > best_score {
            best = Some(c);
            best_score = s;
        }
    }
    (best, best_score)
}

pub fn classify(score: f64) -> &'static str {
    if score >= MATCH_THRESHOLD {
        "matched"
    } else if score >= WEAK_THRESHOLD {
        "weak"
    } else {
        "missing"
    }
}

pub fn primary_artist(artist: &str) -> String {
    PRIMARY_SPLIT.split(artist).next().unwrap_or("").trim().to_string()
}

/// One search: the text and whether to search YouTube Music's Songs only (official audio, clean
/// metadata) or everything (also videos and uploads, for songs that only exist there).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Query {
    pub text: String,
    pub songs_only: bool,
}

/// Good enough to stop searching.
const SURE: f64 = 0.9;

/// The searches for one song, in order, each tried only while the best match is not sure:
/// Songs "artist title", Songs "title" (artist spelled differently), Songs with the artist in
/// Latin letters, then everything for "artist title".
pub fn search_plan(t: &ImportedTrack) -> Vec<Query> {
    let queries = search_queries(t);
    let songs = |text: &str| Query { text: text.to_string(), songs_only: true };
    let mut plan: Vec<Query> = queries.iter().map(|q| songs(q)).collect();
    let main = primary_artist(&t.artist);
    if has_cyrillic(&main) {
        let title = queries.last().cloned().unwrap_or_default();
        plan.push(songs(&format!("{} {title}", translit(&main.to_lowercase()))));
    }
    if let Some(first) = queries.first() {
        plan.push(Query { text: first.clone(), songs_only: false });
    }
    plan
}

pub fn search_queries(t: &ImportedTrack) -> Vec<String> {
    let stripped = NOISE[4].replace_all(&t.title, "");
    let stripped = NOISE[5].replace_all(&stripped, "");
    let title = match stripped.trim() {
        "" => t.title.clone(),
        s => s.to_string(),
    };
    let main = primary_artist(&t.artist);
    if main.is_empty() {
        vec![title]
    } else {
        // The bare title is the fallback when the artist is spelled differently (Cyrillic vs Latin)
        vec![format!("{main} {title}"), title]
    }
}

/// Search YouTube Music for one song, trying a broader query if the first one is weak.
pub async fn match_one<F, Fut>(t: &ImportedTrack, search: &F) -> MatchedTrack
where
    F: Fn(Query) -> Fut,
    Fut: Future<Output = Result<Vec<Track>, String>>,
{
    let mut best: (Option<Track>, f64) = (None, 0.0);
    for q in search_plan(t) {
        let results = search(q).await.unwrap_or_default();
        let top = &results[..results.len().min(10)];
        let (m, s) = pick_best(t, top);
        if s > best.1 {
            best = (m.cloned(), s);
        }
        if best.1 >= SURE {
            break;
        }
    }
    let status = classify(best.1);
    MatchedTrack {
        source: t.clone(),
        status: status.into(),
        score: (best.1 * 1000.0).round() / 1000.0,
        r#match: if status == "missing" { None } else { best.0 },
    }
}
