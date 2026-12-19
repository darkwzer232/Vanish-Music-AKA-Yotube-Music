//! Parser tests on real responses captured without an account (fixtures/*.json.gz).
//! `VANISH_PARSE_DUMP=<dir> cargo test dump_parsed -- --ignored` writes the parsed results,
//! to compare with the Electron parser's output on the same responses.

use super::*;
use std::io::Read;

fn fixture(name: &str) -> Value {
    let path = format!("{}/src/innertube/fixtures/{name}.json.gz", env!("CARGO_MANIFEST_DIR"));
    let file = std::fs::File::open(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let mut text = String::new();
    flate2::read::GzDecoder::new(file).read_to_string(&mut text).expect("gzip");
    serde_json::from_str(&text).expect("json")
}

#[test]
fn search_finds_tracks_artists_and_albums() {
    let r = parse_search("Rick Astley", &fixture("search"));
    let top = r.tracks.first().expect("top track");
    // Named only in the play button's label in this response (the Electron parser said "YouTube Music").
    assert_eq!(top.artist, "Rick Astley");
    assert_eq!(top.artist_id.as_deref(), Some("UCwZEU0wAwIyZb4x5G_KJp2w"));
    assert!(r.tracks.iter().all(|t| t.artist != "YouTube Music"), "artist missing");
    assert!(top.thumbnail.starts_with("https://"));
    assert!(r.tracks.len() >= 5, "tracks: {}", r.tracks.len());
    assert!(r.tracks.iter().filter(|t| t.duration_sec > 0).count() >= 3);
    assert!(r.artists.iter().any(|a| a.id.starts_with("UC")));
    assert!(r.albums.iter().any(|a| a.id.starts_with("MPRE")));
    let mut ids: Vec<_> = r.tracks.iter().map(|t| &t.id).collect();
    ids.dedup();
    assert_eq!(ids.len(), r.tracks.len(), "duplicate tracks");
}

#[test]
fn home_has_titled_shelves_in_page_order() {
    let shelves = parse_home_shelves(&fixture("home"));
    assert!(shelves.len() >= 2, "shelves: {}", shelves.len());
    for (i, s) in shelves.iter().enumerate() {
        assert_eq!(s.id, format!("shelf_{i}"));
        assert!(!s.title.is_empty() && !s.items.is_empty());
    }
}

#[test]
fn album_lists_its_tracks_with_artist() {
    let c = parse_collection("MPREb_dcYZhAh5urI", "album", &fixture("album"));
    assert_ne!(c.title, "Collection");
    assert!(c.tracks.len() >= 3, "tracks: {}", c.tracks.len());
    assert!(c.tracks.iter().all(|t| !t.thumbnail.is_empty()));
    assert!(c.tracks.iter().all(|t| t.duration_sec > 0));
}

#[test]
fn artist_page_has_top_songs_and_related() {
    let c = parse_collection("UCwZEU0wAwIyZb4x5G_KJp2w", "artist", &fixture("artist"));
    assert!(c.title.contains("Rick"), "title: {}", c.title);
    assert!(!c.tracks.is_empty());
    assert!(!c.related.is_empty());
}

#[test]
fn radio_returns_a_queue_without_duplicates() {
    let tracks = parse_next_tracks(&fixture("radio"));
    assert!(tracks.len() >= 10, "tracks: {}", tracks.len());
    assert_eq!(tracks[0].id, "dQw4w9WgXcQ");
    let mut ids: Vec<_> = tracks.iter().map(|t| t.id.clone()).collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), tracks.len());
}

#[test]
fn small_helpers() {
    assert_eq!(parse_duration("3:33"), 213);
    assert_eq!(parse_duration("1:02:03"), 3723);
    assert_eq!(parse_duration("abc"), 0);
    assert!(is_duration("3:33") && is_duration("1:02:03") && !is_duration("2024") && !is_duration("3:3"));
    assert_eq!(upgrade_thumbnail("//lh3.googleusercontent.com/abc=w60-h60"), "https://lh3.googleusercontent.com/abc=w544-h544-l90-rj");
    assert_eq!(upgrade_thumbnail("https://i.ytimg.com/vi/x/hq.jpg"), "https://i.ytimg.com/vi/x/hq.jpg");
}

#[test]
#[ignore]
fn dump_parsed() {
    let dir = std::env::var("VANISH_PARSE_DUMP").expect("VANISH_PARSE_DUMP");
    let write = |name: &str, v: serde_json::Value| std::fs::write(format!("{dir}/{name}.rust.json"), serde_json::to_string_pretty(&v).unwrap()).unwrap();
    write("search", serde_json::to_value(parse_search("Rick Astley", &fixture("search"))).unwrap());
    write("home", serde_json::to_value(parse_home_shelves(&fixture("home"))).unwrap());
    write("album", serde_json::to_value(parse_collection("MPREb_dcYZhAh5urI", "album", &fixture("album"))).unwrap());
    write("artist", serde_json::to_value(parse_collection("UCwZEU0wAwIyZb4x5G_KJp2w", "artist", &fixture("artist"))).unwrap());
    write("radio", serde_json::to_value(parse_next_tracks(&fixture("radio"))).unwrap());
}
