//! YouTube Music (innertube) response parsers, ported from electron/innertube.ts.
//! Pure functions over serde_json values; object key order matters (shelf order), so
//! serde_json runs with `preserve_order`.

use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Clone, Default, Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub artist_id: Option<String>,
    pub album: Option<String>,
    pub album_id: Option<String>,
    pub year: Option<String>,
    pub duration_sec: u32,
    pub thumbnail: String,
    /// Marked "E". Left out of the JSON when false: "not marked" is not "not explicit".
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub explicit: bool,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShelfItem {
    pub id: String,
    pub item_type: String,
    pub title: String,
    pub subtitle: String,
    pub thumbnail: String,
    pub track: Option<Track>,
    pub browse_id: Option<String>,
    pub playlist_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HomeShelf {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub layout: String,
    pub items: Vec<ShelfItem>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct SearchResponse {
    pub query: String,
    pub tracks: Vec<Track>,
    pub artists: Vec<ShelfItem>,
    pub albums: Vec<ShelfItem>,
    pub playlists: Vec<ShelfItem>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CollectionDetail {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    pub description: Option<String>,
    pub thumbnail: String,
    pub tracks: Vec<Track>,
    pub related: Vec<ShelfItem>,
}

// ───────────── helpers ─────────────

fn at<'a>(v: &'a Value, pointer: &str) -> &'a Value {
    v.pointer(pointer).unwrap_or(&Value::Null)
}

fn str_at(v: &Value, pointer: &str) -> Option<String> {
    v.pointer(pointer).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned)
}

pub fn runs_text(v: &Value) -> String {
    if let Some(s) = v.get("simpleText").and_then(Value::as_str) {
        return s.to_owned();
    }
    match v.get("runs").and_then(Value::as_array) {
        Some(runs) => runs.iter().filter_map(|r| r.get("text").and_then(Value::as_str)).collect(),
        None => String::new(),
    }
}

pub fn upgrade_thumbnail(url: &str) -> String {
    if url.is_empty() {
        return String::new();
    }
    let clean = if let Some(rest) = url.strip_prefix("//") { format!("https://{rest}") } else { url.to_owned() };
    if clean.contains("googleusercontent.com") {
        if let Some(idx) = clean.rfind('=').filter(|&i| i > 0) {
            return format!("{}=w544-h544-l90-rj", &clean[..idx]);
        }
    }
    clean
}

fn best_thumbnail(v: &Value) -> String {
    const PATHS: [&str; 5] = [
        "/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails",
        "/thumbnailRenderer/musicThumbnailRenderer/thumbnail/thumbnails",
        "/foregroundThumbnail/musicThumbnailRenderer/thumbnail/thumbnails",
        "/thumbnail/thumbnails",
        "/thumbnails",
    ];
    PATHS
        .iter()
        .find_map(|p| v.pointer(p).and_then(Value::as_array).filter(|a| !a.is_empty()))
        .and_then(|a| a.last())
        .and_then(|t| t.get("url").and_then(Value::as_str))
        .map(upgrade_thumbnail)
        .unwrap_or_default()
}

pub fn parse_duration(s: &str) -> u32 {
    let parts: Option<Vec<u32>> = s.trim().split(':').map(|p| p.parse().ok()).collect();
    match parts.as_deref() {
        Some([m, s]) => m * 60 + s,
        Some([h, m, s]) => h * 3600 + m * 60 + s,
        _ => 0,
    }
}

fn is_duration(s: &str) -> bool {
    let parts: Vec<&str> = s.split(':').collect();
    (parts.len() == 2 || parts.len() == 3)
        && (1..=2).contains(&parts[0].len())
        && parts[1..].iter().all(|p| p.len() == 2)
        && parts.iter().all(|p| p.bytes().all(|b| b.is_ascii_digit()))
}

/// Depth-first search for the first value under `key`, in document order.
pub fn find_first_key<'a>(node: &'a Value, key: &str) -> Option<&'a Value> {
    match node {
        Value::Object(map) => {
            if let Some(v) = map.get(key).filter(|v| truthy(v)) {
                return Some(v);
            }
            map.values().find_map(|v| find_first_key(v, key))
        }
        Value::Array(items) => items.iter().find_map(|v| find_first_key(v, key)),
        _ => None,
    }
}

fn truthy(v: &Value) -> bool {
    !matches!(v, Value::Null | Value::Bool(false)) && v.as_str() != Some("")
}

fn page_type(endpoint_holder: &Value) -> String {
    str_at(
        endpoint_holder,
        "/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType",
    )
    .unwrap_or_default()
}

fn kind_of(page_type: &str, browse_id: &str) -> &'static str {
    if page_type == "MUSIC_PAGE_TYPE_ARTIST" || browse_id.starts_with("UC") {
        "artist"
    } else if page_type == "MUSIC_PAGE_TYPE_ALBUM" || browse_id.starts_with("MPRE") {
        "album"
    } else {
        "playlist"
    }
}

fn split_bullets(s: &str) -> Vec<String> {
    s.split(['•', '·']).map(|p| p.trim().to_owned()).collect()
}

/// "Title - Artist – play" (or "Play Title - Artist"): the part after "Title - ".
fn artist_from_play_label(r: &Value, title: &str) -> Option<String> {
    let label = str_at(
        r,
        "/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/accessibilityPlayData/accessibilityData/label",
    )?;
    let rest = label.split_once(&format!("{title} - "))?.1;
    let artist = rest.rsplit_once('–').map_or(rest, |(a, _)| a).trim();
    (!artist.is_empty()).then(|| artist.to_owned())
}

/// The "Go to artist" entry of an item's menu.
fn menu_artist_id(r: &Value) -> Option<String> {
    at(r, "/menu/menuRenderer/items")
        .as_array()?
        .iter()
        .filter_map(|i| str_at(i, "/menuNavigationItemRenderer/navigationEndpoint/browseEndpoint/browseId"))
        .find(|id| id.starts_with("UC"))
}

// ───────────── items ─────────────

/// The "E" badge.
fn is_explicit(r: &Value) -> bool {
    r.get("badges").and_then(Value::as_array).into_iter().flatten().any(|b| {
        at(b, "/musicInlineBadgeRenderer/icon/iconType").as_str() == Some("MUSIC_EXPLICIT_BADGE")
    })
}

pub fn parse_responsive_item(item: &Value) -> Option<ShelfItem> {
    let r = item.get("musicResponsiveListItemRenderer").unwrap_or(item);
    if r.get("musicItemRendererDisplayPolicy").and_then(Value::as_str) == Some("MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT") {
        return None;
    }
    let flex = r.get("flexColumns").and_then(Value::as_array).filter(|f| !f.is_empty())?;
    let title = runs_text(at(&flex[0], "/musicResponsiveListItemFlexColumnRenderer/text"));
    if title.is_empty() {
        return None;
    }

    let (mut artist, mut artist_id, mut album, mut album_id, mut year) = (String::new(), None, None, None, None);
    let mut duration_sec = 0;
    let mut sub_parts: Vec<String> = Vec::new();
    let col1 = flex.get(1).map(|c| at(c, "/musicResponsiveListItemFlexColumnRenderer/text/runs"));
    for run in col1.and_then(Value::as_array).into_iter().flatten() {
        let text = run.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
        if text.is_empty() || ["•", "·", ",", "&"].contains(&text.as_str()) {
            continue;
        }
        sub_parts.push(text.clone());
        let bid = str_at(run, "/navigationEndpoint/browseEndpoint/browseId");
        let ptype = page_type(run);
        let b = bid.as_deref().unwrap_or_default();
        if ptype == "MUSIC_PAGE_TYPE_ARTIST" || b.starts_with("UC") {
            if artist.is_empty() {
                artist = text;
                artist_id = bid;
            }
        } else if ptype == "MUSIC_PAGE_TYPE_ALBUM" || b.starts_with("MPRE") {
            album = Some(text);
            album_id = bid;
        } else if is_duration(&text) {
            duration_sec = parse_duration(&text);
        } else if text.len() == 4 && text.bytes().all(|b| b.is_ascii_digit()) {
            year = Some(text);
        }
    }
    if duration_sec == 0 {
        for fc in r.get("fixedColumns").and_then(Value::as_array).into_iter().flatten() {
            let txt = runs_text(at(fc, "/musicResponsiveListItemFixedColumnRenderer/text"));
            if txt.contains(':') {
                duration_sec = parse_duration(&txt);
            }
        }
    }
    if artist.is_empty() {
        // Newer search results name no artist in the columns, only in the play button's label.
        if let Some(a) = artist_from_play_label(r, &title) {
            artist = a;
            artist_id = artist_id.or_else(|| menu_artist_id(r));
        }
    }
    if artist.is_empty() {
        const SKIP: [&str; 7] = ["song", "video", "трек", "композиция", "видео", "сингл", "single"];
        artist = sub_parts
            .iter()
            .find(|p| !SKIP.contains(&p.to_lowercase().as_str()) && !p.contains(':'))
            .cloned()
            .unwrap_or_else(|| "YouTube Music".into());
    }

    let video_id = str_at(r, "/playlistItemData/videoId")
        .or_else(|| {
            str_at(r, "/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId")
        })
        .or_else(|| str_at(&flex[0], "/musicResponsiveListItemFlexColumnRenderer/text/runs/0/navigationEndpoint/watchEndpoint/videoId"));
    let thumbnail = best_thumbnail(r);
    let subtitle = sub_parts.join(" · ");

    if let Some(id) = video_id {
        let track = Track {
            id: id.clone(), title: title.clone(), artist, artist_id, album, album_id, year, duration_sec,
            thumbnail: thumbnail.clone(), explicit: is_explicit(r),
        };
        return Some(ShelfItem { id, item_type: "track".into(), title, subtitle, thumbnail, track: Some(track), ..Default::default() });
    }
    let browse_id = str_at(r, "/navigationEndpoint/browseEndpoint/browseId")?;
    let kind = kind_of(&page_type(r), &browse_id);
    Some(ShelfItem {
        id: browse_id.clone(),
        item_type: kind.into(),
        title,
        subtitle,
        thumbnail,
        track: None,
        playlist_id: (kind == "playlist").then(|| browse_id.clone()),
        browse_id: Some(browse_id),
    })
}

pub fn parse_two_row_item(item: &Value) -> Option<ShelfItem> {
    let r = item.get("musicTwoRowItemRenderer").unwrap_or(item);
    let title = runs_text(at(r, "/title"));
    if title.is_empty() {
        return None;
    }
    let subtitle = runs_text(at(r, "/subtitle"));
    let thumbnail = best_thumbnail(r);
    let video_id = str_at(r, "/navigationEndpoint/watchEndpoint/videoId");
    let watch_playlist_id = str_at(r, "/navigationEndpoint/watchEndpoint/playlistId");
    let browse_id = str_at(r, "/navigationEndpoint/browseEndpoint/browseId");
    let playlist_id = str_at(r, "/navigationEndpoint/watchPlaylistEndpoint/playlistId")
        .or_else(|| {
            str_at(r, "/thumbnailOverlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchPlaylistEndpoint/playlistId")
        })
        .or_else(|| watch_playlist_id.clone());
    // Cards that open a collection or a mix stay collections, even with a first videoId.
    let is_collection = browse_id.is_some()
        || (video_id.is_none() && playlist_id.is_some())
        || watch_playlist_id.as_deref().is_some_and(|w| {
            ["RDCLAK", "RDTMAK", "RDAMPL", "PL", "OLAK"].iter().any(|p| w.starts_with(p))
        });

    if let (Some(id), false) = (&video_id, is_collection) {
        let artist = split_bullets(&subtitle).into_iter().next().filter(|a| !a.is_empty()).unwrap_or_else(|| "YouTube Music".into());
        let track = Track { id: id.clone(), title: title.clone(), artist, thumbnail: thumbnail.clone(), ..Default::default() };
        return Some(ShelfItem {
            id: id.clone(), item_type: "track".into(), title, subtitle, thumbnail, track: Some(track), browse_id: None, playlist_id,
        });
    }
    let bid = browse_id.or_else(|| playlist_id.clone())?;
    let kind = kind_of(&page_type(r), &bid);
    Some(ShelfItem {
        id: bid.clone(), item_type: kind.into(), title, subtitle, thumbnail, track: None, browse_id: Some(bid), playlist_id,
    })
}

// ───────────── pages ─────────────

pub fn parse_home_shelves(raw: &Value) -> Vec<HomeShelf> {
    fn walk(node: &Value, out: &mut Vec<HomeShelf>) {
        match node {
            Value::Array(items) => items.iter().for_each(|n| walk(n, out)),
            Value::Object(map) => {
                if let Some(c) = map.get("musicCarouselShelfRenderer").filter(|v| truthy(v)) {
                    let title = runs_text(at(c, "/header/musicCarouselShelfBasicHeaderRenderer/title"));
                    let subtitle = Some(runs_text(at(c, "/header/musicCarouselShelfBasicHeaderRenderer/strapline"))).filter(|s| !s.is_empty());
                    let items: Vec<ShelfItem> = c
                        .get("contents")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(|e| {
                            if e.get("musicResponsiveListItemRenderer").is_some() {
                                parse_responsive_item(e)
                            } else if e.get("musicTwoRowItemRenderer").is_some() {
                                parse_two_row_item(e)
                            } else {
                                None
                            }
                        })
                        .collect();
                    if !title.is_empty() && !items.is_empty() {
                        let all_tracks = items.iter().all(|i| i.track.is_some());
                        let layout = if all_tracks && items.len() >= 4 {
                            "compact-grid"
                        } else if items.iter().any(|i| i.item_type == "playlist" || i.item_type == "album") {
                            "playlist-row"
                        } else {
                            "square-row"
                        };
                        out.push(HomeShelf { id: format!("shelf_{}", out.len()), title, subtitle, layout: layout.into(), items });
                    }
                    return;
                }
                if let Some(sh) = map.get("musicShelfRenderer").filter(|v| truthy(v)) {
                    let title = runs_text(at(sh, "/title"));
                    let items: Vec<ShelfItem> =
                        sh.get("contents").and_then(Value::as_array).into_iter().flatten().filter_map(parse_responsive_item).collect();
                    if !title.is_empty() && !items.is_empty() {
                        out.push(HomeShelf { id: format!("shelf_{}", out.len()), title, subtitle: None, layout: "compact-grid".into(), items });
                    }
                    return;
                }
                map.values().for_each(|v| walk(v, out));
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(raw, &mut out);
    out
}

pub fn collect_two_row_items(node: &Value, out: &mut Vec<ShelfItem>) {
    match node {
        Value::Array(items) => items.iter().for_each(|n| collect_two_row_items(n, out)),
        Value::Object(map) => {
            if map.get("musicTwoRowItemRenderer").is_some_and(truthy) {
                out.extend(parse_two_row_item(node));
                return;
            }
            map.values().for_each(|v| collect_two_row_items(v, out));
        }
        _ => {}
    }
}

fn collect_responsive_items(node: &Value, out: &mut Vec<ShelfItem>) {
    match node {
        Value::Array(items) => items.iter().for_each(|n| collect_responsive_items(n, out)),
        Value::Object(map) => {
            if map.get("musicResponsiveListItemRenderer").is_some_and(truthy) {
                out.extend(parse_responsive_item(node));
                return;
            }
            if let Some(c) = map.get("musicCardShelfRenderer").filter(|v| truthy(v)) {
                // The "top result" card above search results.
                let title = runs_text(at(c, "/title"));
                let subtitle = runs_text(at(c, "/subtitle"));
                let thumbnail = best_thumbnail(c);
                let vid = str_at(c, "/title/runs/0/navigationEndpoint/watchEndpoint/videoId");
                let bid = str_at(c, "/title/runs/0/navigationEndpoint/browseEndpoint/browseId");
                if let (false, Some(vid)) = (title.is_empty(), vid) {
                    let parts = split_bullets(&subtitle);
                    let artist = parts
                        .get(1)
                        .filter(|a| !a.is_empty())
                        .or_else(|| parts.first().filter(|a| !a.is_empty()))
                        .cloned()
                        .unwrap_or_else(|| "YouTube Music".into());
                    let track = Track { id: vid.clone(), title: title.clone(), artist, thumbnail: thumbnail.clone(), ..Default::default() };
                    out.push(ShelfItem { id: vid, item_type: "track".into(), title, subtitle, thumbnail, track: Some(track), ..Default::default() });
                } else if let (false, Some(bid)) = (title.is_empty(), bid) {
                    let kind = kind_of("", &bid);
                    out.push(ShelfItem { id: bid.clone(), item_type: kind.into(), title, subtitle, thumbnail, browse_id: Some(bid), ..Default::default() });
                }
            }
            map.values().for_each(|v| collect_responsive_items(v, out));
        }
        _ => {}
    }
}

pub fn parse_search(query: &str, raw: &Value) -> SearchResponse {
    let mut found = Vec::new();
    collect_responsive_items(raw, &mut found);
    let mut resp = SearchResponse { query: query.to_owned(), ..Default::default() };
    for it in found {
        let push = |list: &mut Vec<ShelfItem>, it: ShelfItem| {
            if !list.iter().any(|x| x.id == it.id) {
                list.push(it);
            }
        };
        match it.item_type.as_str() {
            "track" => {
                if let Some(t) = it.track {
                    if !resp.tracks.iter().any(|x| x.id == t.id) {
                        resp.tracks.push(t);
                    }
                }
            }
            "artist" => push(&mut resp.artists, it),
            "album" => push(&mut resp.albums, it),
            "playlist" => push(&mut resp.playlists, it),
            _ => {}
        }
    }
    resp
}

pub fn parse_collection(id: &str, kind: &str, raw: &Value) -> CollectionDetail {
    let header = ["/header/musicImmersiveHeaderRenderer", "/header/musicDetailHeaderRenderer", "/header/musicVisualHeaderRenderer"]
        .iter()
        .find_map(|p| raw.pointer(p).filter(|v| truthy(v)))
        .or_else(|| find_first_key(raw, "musicResponsiveHeaderRenderer"))
        .unwrap_or(&Value::Null);
    let title = Some(runs_text(at(header, "/title"))).filter(|t| !t.is_empty()).unwrap_or_else(|| "Collection".into());
    let subtitle = match header.get("subtitle").filter(|v| truthy(v)) {
        Some(v) => runs_text(v),
        None => runs_text(at(header, "/straplineTextOne")),
    };
    let description = Some(runs_text(at(header, "/description")))
        .filter(|d| !d.is_empty())
        .or_else(|| Some(runs_text(at(header, "/description/musicDescriptionShelfRenderer/description"))).filter(|d| !d.is_empty()));
    let thumbnail = best_thumbnail(header);

    // Only the primary track list: never mix "suggested" or "related" songs into a playlist.
    let mut items: Vec<ShelfItem> = Vec::new();
    if let Some(contents) = find_first_key(raw, "musicPlaylistShelfRenderer").and_then(|s| s.get("contents")).and_then(Value::as_array) {
        items.extend(contents.iter().filter_map(parse_responsive_item));
    } else {
        let sections = [
            "/contents/twoColumnBrowseResultsRenderer/secondaryContents/sectionListRenderer/contents",
            "/contents/singleColumnBrowseResultsRenderer/tabs/0/tabRenderer/content/sectionListRenderer/contents",
        ]
        .iter()
        .find_map(|p| raw.pointer(p).and_then(Value::as_array));
        if let Some(shelf) = sections.and_then(|s| s.iter().find_map(|sec| sec.get("musicShelfRenderer"))) {
            items.extend(shelf.get("contents").and_then(Value::as_array).into_iter().flatten().filter_map(parse_responsive_item));
        }
        if items.is_empty() {
            collect_responsive_items(raw, &mut items);
        }
    }

    let mut tracks: Vec<Track> = Vec::new();
    for it in items {
        if let Some(mut t) = it.track {
            if tracks.iter().any(|x| x.id == t.id) {
                continue;
            }
            if t.thumbnail.is_empty() {
                t.thumbnail = thumbnail.clone();
            }
            if t.artist == "YouTube Music" && kind == "artist" {
                t.artist = title.clone();
            }
            tracks.push(t);
        }
    }
    let mut related: Vec<ShelfItem> = Vec::new();
    for it in parse_home_shelves(raw).into_iter().flat_map(|s| s.items) {
        if it.item_type != "track" && !related.iter().any(|x| x.id == it.id) {
            related.push(it);
        }
    }
    CollectionDetail { id: id.to_owned(), kind: kind.to_owned(), title, subtitle, description, thumbnail, tracks, related }
}

pub fn parse_next_tracks(raw: &Value) -> Vec<Track> {
    fn walk(node: &Value, out: &mut Vec<Track>) {
        match node {
            Value::Array(items) => items.iter().for_each(|n| walk(n, out)),
            Value::Object(map) => {
                if let Some(r) = map.get("playlistPanelVideoRenderer").filter(|v| truthy(v)) {
                    let vid = str_at(r, "/videoId");
                    let title = runs_text(at(r, "/title"));
                    if let (Some(id), false) = (vid, title.is_empty()) {
                        if !out.iter().any(|t| t.id == id) {
                            let byline = match r.get("shortBylineText").filter(|v| truthy(v)) {
                                Some(v) => runs_text(v),
                                None => runs_text(at(r, "/longBylineText")),
                            };
                            let artist = split_bullets(&byline).into_iter().next().filter(|a| !a.is_empty()).unwrap_or_else(|| "YouTube Music".into());
                            out.push(Track {
                                id,
                                title,
                                artist,
                                duration_sec: parse_duration(&runs_text(at(r, "/lengthText"))),
                                thumbnail: best_thumbnail(r),
                                explicit: is_explicit(r),
                                ..Default::default()
                            });
                        }
                    }
                    return;
                }
                map.values().for_each(|v| walk(v, out));
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(raw, &mut out);
    out
}

/// Account name and avatar from `account/account_menu`.
pub fn parse_account(raw: &Value) -> (Option<String>, Option<String>) {
    let Some(h) = find_first_key(raw, "activeAccountHeaderRenderer") else { return (None, None) };
    let name = Some(runs_text(at(h, "/accountName"))).filter(|n| !n.is_empty());
    let avatar = at(h, "/accountPhoto/thumbnails")
        .as_array()
        .and_then(|a| a.last())
        .and_then(|t| t.get("url").and_then(Value::as_str))
        .map(upgrade_thumbnail);
    (name, avatar)
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
