//! Port of tests/importParsers.test.ts and tests/importMatcher.test.ts, plus the Rust-only parts.

use super::matcher::*;
use super::parsers::*;
use super::sources::{parse_soundcloud_page, parse_spotify_embed, token_from_fragment};
use super::*;

fn t(title: &str, artist: &str, album: Option<&str>, dur: Option<u32>) -> ImportedTrack {
    ImportedTrack { title: title.into(), artist: artist.into(), album: album.map(Into::into), duration_sec: dur }
}

fn yt(id: &str, title: &str, artist: &str, dur: u32) -> Track {
    Track { id: id.into(), title: title.into(), artist: artist.into(), duration_sec: dur, ..Default::default() }
}

fn line(s: &str) -> (String, String, Option<u32>) {
    let p = parse_line(s).expect(s);
    (p.artist, p.title, p.duration_sec)
}

// ───────────── parseLine ─────────────

#[test]
fn line_splits_on_any_spaced_dash() {
    assert_eq!(line("Кино — Группа крови").0, "Кино");
    assert_eq!(line("Кино — Группа крови").1, "Группа крови");
    assert_eq!(line("Daft Punk - Get Lucky"), ("Daft Punk".into(), "Get Lucky".into(), None));
    assert_eq!(line("Radiohead – Creep").1, "Creep");
    assert_eq!(line("Jay-Z - 99 Problems"), ("Jay-Z".into(), "99 Problems".into(), None));
}

#[test]
fn line_strips_numbering_bullets_and_duration() {
    assert_eq!(parse_line("12. Radiohead - Creep 3:56"), Some(t("Creep", "Radiohead", None, Some(236))));
    assert_eq!(line("• Muse - Uprising (5:03)"), ("Muse".into(), "Uprising".into(), Some(303)));
}

#[test]
fn line_keeps_titles_with_by_and_skips_comments() {
    assert_eq!(line("Ben E. King - Stand by Me").1, "Stand by Me");
    assert_eq!(line("Stand by Me"), (String::new(), "Stand by Me".into(), None));
    assert_eq!(parse_line("   "), None);
    assert_eq!(parse_line("# my list"), None);
}

// ───────────── CSV / M3U ─────────────

#[test]
fn csv_quotes_and_escaped_quotes() {
    assert_eq!(parse_csv("a,b\n\"x, y\",\"say \"\"hi\"\"\"\n"), vec![vec!["a", "b"], vec!["x, y", "say \"hi\""]]);
}

#[test]
fn csv_exportify_export() {
    let csv = "Track URI,Track Name,Artist Name(s),Album Name,Duration (ms),ISRC\r\n\
               spotify:track:1,Get Lucky,\"Daft Punk, Pharrell Williams\",Random Access Memories,369626,USQX91300108";
    assert_eq!(
        parse_csv_tracks(csv),
        vec![t("Get Lucky", "Daft Punk, Pharrell Williams", Some("Random Access Memories"), Some(370))]
    );
}

#[test]
fn csv_semicolons_and_russian_headers() {
    let csv = "Исполнитель;Название;Альбом\nКино;Звезда по имени Солнце;Звезда по имени Солнце";
    assert_eq!(
        parse_csv_tracks(csv),
        vec![t("Звезда по имени Солнце", "Кино", Some("Звезда по имени Солнце"), None)]
    );
}

#[test]
fn m3u_labels_durations_and_file_names() {
    let m3u = "#EXTM3U\n#EXTINF:236,Radiohead - Creep\nC:\\Music\\creep.mp3\n#EXTINF:-1,Muse - Uprising\nhttp://x/stream";
    assert_eq!(parse_m3u(m3u), vec![t("Creep", "Radiohead", None, Some(236)), t("Uprising", "Muse", None, None)]);
    let from_name = parse_m3u("D:/music/Muse%20-%20Hysteria.flac");
    assert_eq!((from_name[0].artist.as_str(), from_name[0].title.as_str()), ("Muse", "Hysteria"));
}

// ───────────── parseImportFile ─────────────

#[test]
fn spotify_your_library_is_likes_without_duplicates() {
    let json = r#"{"tracks":[
        {"artist":"Daft Punk","album":"Discovery","track":"One More Time","uri":"spotify:track:1"},
        {"artist":"Daft Punk","album":"Discovery","track":"One More Time","uri":"spotify:track:1"}],"albums":[]}"#;
    let cols = parse_import_file(json, "YourLibrary.json");
    assert_eq!(cols.len(), 1);
    assert_eq!((cols[0].kind.as_str(), cols[0].name.as_str()), ("likes", "Spotify — Liked Songs"));
    assert_eq!(cols[0].tracks.len(), 1);
}

#[test]
fn spotify_playlist_export_keeps_non_empty_playlists() {
    let json = r#"{"playlists":[
        {"name":"Road","items":[{"track":{"trackName":"Highway Star","artistName":"Deep Purple","albumName":"Machine Head"}}]},
        {"name":"Empty","items":[]},
        {"name":"Chill","items":[{"track":{"trackName":"Teardrop","artistName":"Massive Attack"}}]}]}"#;
    let cols = parse_import_file(json, "Playlist1.json");
    assert_eq!(cols.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["Road", "Chill"]);
    assert_eq!(cols[0].tracks[0], t("Highway Star", "Deep Purple", Some("Machine Head"), None));
}

#[test]
fn generic_json_with_api_shaped_objects() {
    let json = r#"[{"name":"Creep","artists":[{"name":"Radiohead"}],"duration_ms":236000}]"#;
    assert_eq!(parse_import_file(json, "export.json")[0].tracks, vec![t("Creep", "Radiohead", None, Some(236))]);
}

#[test]
fn bom_plain_text_and_likes_by_name() {
    let cols = parse_import_file("\u{feff}Кино — Кукушка\nRadiohead - Creep\n", "Любимое.txt");
    assert_eq!(cols[0].kind, "playlist");
    assert_eq!(cols[0].name, "Любимое");
    assert_eq!(cols[0].tracks.iter().map(|t| t.artist.as_str()).collect::<Vec<_>>(), ["Кино", "Radiohead"]);
    assert_eq!(parse_import_file("A - B", "Liked Songs.txt")[0].kind, "likes");
    assert!(parse_import_file("  \n ", "x.txt").is_empty());
}

// ───────────── matcher ─────────────

#[test]
fn normalize_drops_noise_keeps_cyrillic() {
    assert_eq!(normalize("Get Lucky (feat. Pharrell Williams) [Official Video]"), "get lucky");
    assert_eq!(normalize("Bohemian Rhapsody - Remastered 2011"), "bohemian rhapsody");
    assert_eq!(normalize("Beyoncé"), "beyonce");
    assert_eq!(normalize("Ёлка"), "елка");
}

#[test]
fn similarity_scores() {
    assert_eq!(title_similarity("Creep", "Creep (Remastered 2009)"), 1.0);
    assert!(title_similarity("Creep", "Karma Police") < 0.2);
    assert_eq!(artist_similarity("Daft Punk, Pharrell Williams", "Pharrell Williams"), 1.0);
    assert_eq!(artist_similarity("Daft Punk", "Daft Punk & Julian Casablancas"), 1.0);
    assert_eq!(artist_similarity("Radiohead", "Coldplay"), 0.0);
    assert_eq!(artist_similarity("", "Anyone"), 0.5);
}

#[test]
fn original_beats_live_cover_and_remix() {
    let source = t("Creep", "Radiohead", None, Some(236));
    let original = yt("a", "Creep", "Radiohead", 239);
    let live = yt("b", "Creep (Live)", "Radiohead", 260);
    let cover = yt("c", "Creep", "Postmodern Jukebox", 240);
    let cands = [live.clone(), cover, original.clone()];
    let (best, score) = pick_best(&source, &cands);
    assert_eq!(best.map(|b| b.id.as_str()), Some("a"));
    assert_eq!(classify(score), "matched");
    assert!(score_candidate(&source, &live) < score_candidate(&source, &original));
    assert_ne!(classify(score_candidate(&source, &yt("c", "Creep", "TLC", 269))), "matched");
    let acoustic = t("Creep (Acoustic)", "Radiohead", None, None);
    assert_eq!(classify(score_candidate(&acoustic, &yt("x", "Creep (Acoustic)", "Radiohead", 250))), "matched");
}

#[test]
fn queries_main_artist_then_title() {
    assert_eq!(
        search_queries(&t("Get Lucky (feat. Pharrell Williams)", "Daft Punk, Pharrell Williams", None, None)),
        ["Daft Punk Get Lucky", "Get Lucky"]
    );
    assert_eq!(search_queries(&t("Unknown song", "", None, None)), ["Unknown song"]);
}

#[test]
fn latin_and_cyrillic_spellings_match() {
    assert_eq!(artist_similarity("Кино", "Kino"), 1.0);
    assert!(title_similarity("Группа крови", "Gruppa krovi") > 0.99);
    let source = t("Кукушка", "Кино", None, Some(401));
    assert_eq!(classify(score_candidate(&source, &yt("k", "Kukushka", "Kino", 400))), "matched");
}

#[test]
fn studio_track_is_not_a_sure_match_for_a_live_or_long_edit() {
    let live = t("Creep (Live)", "Radiohead", None, Some(260));
    assert!(score_candidate(&live, &yt("s", "Creep", "Radiohead", 239)) < score_candidate(&live, &yt("l", "Creep (Live)", "Radiohead", 262)));
    let source = t("Strobe", "deadmau5", None, Some(214));
    assert_ne!(classify(score_candidate(&source, &yt("e", "Strobe", "deadmau5", 637))), "matched");
}

#[test]
fn search_plan_tries_songs_first_then_latin_then_everything() {
    let plan = search_plan(&t("Кукушка", "Кино", None, None));
    let texts: Vec<(&str, bool)> = plan.iter().map(|q| (q.text.as_str(), q.songs_only)).collect();
    assert_eq!(texts, [("Кино Кукушка", true), ("Кукушка", true), ("kino Кукушка", true), ("Кино Кукушка", false)]);
}

#[test]
fn cyrillic_conjunction_splits_artists() {
    // Electron's ASCII-only \b never split "и"; here it does.
    assert_eq!(split_artists("Кино и Аквариум"), ["кино", "аквариум"]);
}

#[test]
fn match_one_falls_back_and_survives_errors() {
    tauri::async_runtime::block_on(async {
        let calls = Arc::new(AtomicUsize::new(0));
        let c = calls.clone();
        let search = move |q: Query| {
            c.fetch_add(1, Ordering::Relaxed);
            async move { Ok(if q.text == "Кино Кукушка" { vec![] } else { vec![yt("k1", "Кукушка", "Кино", 400)] }) }
        };
        let r = match_one(&t("Кукушка", "Кино", None, Some(401)), &search).await;
        assert_eq!(calls.load(Ordering::Relaxed), 2);
        assert_eq!((r.status.as_str(), r.r#match.map(|m| m.id)), ("matched", Some("k1".to_string())));

        let failing = |_q: Query| async { Err::<Vec<Track>, String>("network".into()) };
        let r = match_one(&t("Nothing", "Nobody", None, None), &failing).await;
        assert_eq!((r.status.as_str(), r.score, r.r#match.is_none()), ("missing", 0.0, true));
    });
}

#[test]
fn match_all_keeps_order_limits_parallelism_and_cancels() {
    tauri::async_runtime::block_on(async {
        let in_flight = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let (f, p) = (in_flight.clone(), peak.clone());
        let search = move |q: Query| {
            let (f, p) = (f.clone(), p.clone());
            async move {
                let now = f.fetch_add(1, Ordering::SeqCst) + 1;
                p.fetch_max(now, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(5)).await;
                f.fetch_sub(1, Ordering::SeqCst);
                let title = q.text.trim_start_matches("Artist ").to_string();
                Ok(vec![yt(&title, &title, "Artist", 200)])
            }
        };
        let list: Vec<_> = (0..9).map(|i| t(&format!("Song {i}"), "Artist", None, Some(200))).collect();
        let last = Arc::new(AtomicUsize::new(0));
        let l = last.clone();
        let out = match_all(&list, search.clone(), move |done, _| { l.fetch_max(done, Ordering::SeqCst); }, Arc::new(AtomicBool::new(false)), 3).await;
        let ids: Vec<_> = out.iter().map(|r| r.r#match.as_ref().map(|m| m.id.clone()).unwrap_or_default()).collect();
        assert_eq!(ids, list.iter().map(|t| t.title.clone()).collect::<Vec<_>>());
        assert!(peak.load(Ordering::SeqCst) <= 3);
        assert_eq!(last.load(Ordering::SeqCst), 9);

        let stop = Arc::new(AtomicBool::new(false));
        let s = stop.clone();
        let partial = match_all(&list, search, move |done, _| if done >= 2 { s.store(true, Ordering::SeqCst) }, stop, 3).await;
        assert!(partial.len() < list.len());
    });
}

// ───────────── sources (offline parts) ─────────────

#[test]
fn spotify_embed_page() {
    let html = r#"<html><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"state":{"data":{"entity":{
        "name":"Road","trackList":[{"title":"Highway Star","subtitle":"Deep Purple","duration":367000},{"title":"","subtitle":"x"}]}}}}}}</script></html>"#;
    let col = parse_spotify_embed("playlist", "abc", html).unwrap();
    assert_eq!((col.id.as_str(), col.name.as_str()), ("spotify:playlist:abc", "Road"));
    assert_eq!(col.tracks, vec![t("Highway Star", "Deep Purple", None, Some(367))]);
    assert!(col.truncated_note.is_none());
    assert!(parse_spotify_embed("playlist", "abc", "<html></html>").is_err());
}

#[test]
fn soundcloud_set_page_keeps_full_tracks_and_notes_the_rest() {
    let html = r#"<script>window.__sc_hydration = [{"hydratable":"user","data":{}},{"hydratable":"playlist","data":{
        "id":12,"title":"Soulhack","track_count":4,"tracks":[
        {"id":1,"title":"City Ports","user":{"username":"Forss"},"duration":142233},
        {"id":2,"title":"Daft Punk - Around the World","user":{"username":"uploader"},"duration":429000},
        {"id":3,"title":"Song - Extended Mix","user":{"username":"DJ"},"publisher_metadata":{"artist":""},"duration":300000},
        {"id":4}]}}];</script>"#;
    let col = parse_soundcloud_page(html).unwrap();
    assert_eq!(col.name, "Soulhack");
    assert_eq!(
        col.tracks,
        vec![
            t("City Ports", "Forss", None, Some(142)),
            t("Around the World", "Daft Punk", None, Some(429)),
            t("Song - Extended Mix", "DJ", None, Some(300)),
        ]
    );
    assert!(col.truncated_note.as_deref().unwrap_or("").contains("3 из 4"));

    let track = r#"<script>window.__sc_hydration = [{"hydratable":"sound","data":{"id":9,"title":"Flickermood",
        "user":{"username":"Forss"},"publisher_metadata":{"artist":"Forss","album_title":"Soulhack"},"duration":213886}}];</script>"#;
    assert_eq!(parse_soundcloud_page(track).unwrap().tracks, vec![t("Flickermood", "Forss", Some("Soulhack"), Some(214))]);
    assert!(parse_soundcloud_page("<html></html>").is_err());
}

#[test]
fn yandex_token_from_redirect() {
    assert_eq!(
        token_from_fragment("https://music.yandex.ru/#access_token=y0_AbC&token_type=bearer&expires_in=31536000").as_deref(),
        Some("y0_AbC")
    );
    assert_eq!(token_from_fragment("https://oauth.yandex.ru/authorize?response_type=token"), None);
    assert_eq!(token_from_fragment("https://x/#error=access_denied"), None);
}

#[test]
fn text_import_rejects_empty_lists() {
    assert!(load_text("   ".into(), Some("x.txt".into())).is_err());
    assert_eq!(load_text("Muse - Uprising".into(), None).unwrap()[0].name, "Список");
}
