//! Three-way merge of the synced documents. `base` is what this device and the server last
//! agreed on, so a change on either side is visible as "differs from base": a track removed
//! on the phone stays removed, a track added on the PC is kept, and when both sides changed
//! the same thing this device's version wins.

use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

pub const MAX_HISTORY: usize = 200;
pub const MAX_SEARCH_HISTORY: usize = 20;

/// Settings that belong to one device (keys, window position, tray, Discord, the sync setup).
pub const LOCAL_SETTINGS: &[&str] =
    &["hotkeys", "island", "minimizeToTray", "memorySaver", "motion", "gameMode", "discordRpc", "discordClientId", "syncUrl", "syncKey"];

/// Generic merge: equal sides, or one side unchanged, settle it; objects merge key by key;
/// anything else that changed on both sides keeps the local value.
pub fn merge_value(base: Option<&Value>, local: &Value, remote: &Value) -> Value {
    if local == remote {
        return local.clone();
    }
    match base {
        Some(b) if b == local => return remote.clone(),
        Some(b) if b == remote => return local.clone(),
        _ => {}
    }
    match (local, remote) {
        (Value::Object(l), Value::Object(r)) => {
            let b = base.and_then(Value::as_object);
            let mut out = Map::new();
            for (k, lv) in l {
                let bv = b.and_then(|b| b.get(k));
                match r.get(k) {
                    Some(rv) => {
                        out.insert(k.clone(), merge_value(bv, lv, rv));
                    }
                    // removed remotely and untouched here: drop it; otherwise keep ours
                    None if bv == Some(lv) => {}
                    None => {
                        out.insert(k.clone(), lv.clone());
                    }
                }
            }
            for (k, rv) in r {
                if l.contains_key(k) {
                    continue;
                }
                let bv = b.and_then(|b| b.get(k));
                // added remotely (or changed remotely after we removed it): keep it
                if bv.is_none() || bv != Some(rv) {
                    out.insert(k.clone(), rv.clone());
                }
            }
            Value::Object(out)
        }
        _ => local.clone(),
    }
}

/// Three-way merge of a list of items with an identity (tracks by id, playlists by id).
/// Local order is kept; items added on the other device go to the front, as new items do here.
pub fn merge_list(
    base: Option<&[Value]>,
    local: &[Value],
    remote: &[Value],
    key: &dyn Fn(&Value) -> Option<String>,
    item: &dyn Fn(Option<&Value>, &Value, &Value) -> Value,
) -> Vec<Value> {
    let find = |list: &[Value], k: &str| list.iter().find(|v| key(v).as_deref() == Some(k)).cloned();
    let base_keys: HashSet<String> = base.unwrap_or(&[]).iter().filter_map(|v| key(v)).collect();
    let local_keys: HashSet<String> = local.iter().filter_map(|v| key(v)).collect();


    // Removed here: gone, unless the other device changed it meanwhile.
    let changed = |v: &Value, k: &str| base.and_then(|b| find(b, k)).as_ref() != Some(v);
    let mut added: Vec<Value> = remote
        .iter()
        .filter(|v| key(v).is_some_and(|k| !local_keys.contains(&k) && (!base_keys.contains(&k) || changed(v, &k))))
        .cloned()
        .collect();
    let mut seen: HashSet<String> = added.iter().filter_map(|v| key(v)).collect();
    for lv in local {
        let Some(k) = key(lv) else { continue };
        if !seen.insert(k.clone()) {
            continue;
        }
        let bv = base.and_then(|b| find(b, &k));
        match remote.iter().find(|v| key(v).as_deref() == Some(k.as_str())) {
            Some(rv) => added.push(item(bv.as_ref(), lv, rv)),
            // removed on the other device: drop it unless it was new or changed here

            None if bv.as_ref() == Some(lv) => {}
            None => added.push(lv.clone()),
        }
    }
    added
}

fn track_id(v: &Value) -> Option<String> {
    v.get("id").and_then(Value::as_str).map(str::to_string)
}

fn arr<'a>(v: Option<&'a Value>, k: &str) -> Option<&'a [Value]> {
    v.and_then(|v| v.get(k)).and_then(Value::as_array).map(Vec::as_slice)
}

fn playlist(base: Option<&Value>, local: &Value, remote: &Value) -> Value {
    let mut out = merge_value(base, local, remote);
    let tracks = merge_list(
        arr(base, "tracks"),
        arr(Some(local), "tracks").unwrap_or(&[]),
        arr(Some(remote), "tracks").unwrap_or(&[]),
        &track_id,
        &|b, l, r| merge_value(b, l, r),
    );
    if let Some(o) = out.as_object_mut() {
        o.insert("tracks".into(), Value::Array(tracks));
    }
    out
}

/// The union, newest first, one entry per track (the app moves a replayed track to the top
/// rather than adding it twice). A play both sides knew and one of them no longer has was
/// cleared there, so it goes.
fn history(base: Option<&[Value]>, local: &[Value], remote: &[Value]) -> Vec<Value> {
    let at = |v: &Value| v.get("playedAt").and_then(Value::as_i64).unwrap_or(0);
    let id = |v: &Value| v.pointer("/track/id").and_then(Value::as_str).unwrap_or("").to_string();
    let known: HashMap<String, i64> = base.unwrap_or(&[]).iter().map(|v| (id(v), at(v))).collect();
    let kept = |list: &'_ [Value], other: &[Value]| -> Vec<Value> {
        let there: HashSet<String> = other.iter().map(id).collect();
        list.iter().filter(|v| there.contains(&id(v)) || known.get(&id(v)).is_none_or(|t| at(v) > *t)).cloned().collect()
    };
    let (l, r) = (kept(local, remote), kept(remote, local));
    let mut all: Vec<&Value> = l.iter().chain(&r).collect();
    all.sort_by_key(|v| std::cmp::Reverse(at(v)));
    let mut seen = HashSet::new();
    all.into_iter()
        .filter(|v| seen.insert(v.pointer("/track/id").and_then(Value::as_str).unwrap_or("").to_string()))
        .take(MAX_HISTORY)
        .cloned()
        .collect()
}

/// The synced part of the library: everything but `lastSession`, which is its own document.
pub fn library_doc(lib: &Value) -> Value {
    let mut doc = lib.clone();
    if let Some(o) = doc.as_object_mut() {
        o.remove("lastSession");
    }
    doc
}

pub fn merge_library(base: Option<&Value>, local: &Value, remote: &Value) -> Value {
    let mut out = merge_value(base, local, remote);
    let o = match out.as_object_mut() {
        Some(o) => o,
        None => return out,
    };
    let list = |k: &str| (arr(base, k), arr(Some(local), k).unwrap_or(&[]), arr(Some(remote), k).unwrap_or(&[]));
    let (b, l, r) = list("favorites");
    o.insert("favorites".into(), Value::Array(merge_list(b, l, r, &track_id, &|b, l, r| merge_value(b, l, r))));
    let (b, l, r) = list("playlists");
    o.insert("playlists".into(), Value::Array(merge_list(b, l, r, &track_id, &playlist)));
    let (b, l, r) = list("history");
    o.insert("history".into(), Value::Array(history(b, l, r)));
    let (b, l, r) = list("searchHistory");
    let text = |v: &Value| v.as_str().map(str::to_lowercase);
    let mut searches = merge_list(b, l, r, &text, &|_, l, _| l.clone());
    searches.truncate(MAX_SEARCH_HISTORY);
    o.insert("searchHistory".into(), Value::Array(searches));
    out
}

/// The synced part of the settings.
pub fn settings_doc(settings: &Value) -> Value {
    let mut doc = settings.clone();
    if let Some(o) = doc.as_object_mut() {
        for k in LOCAL_SETTINGS {
            o.remove(*k);
        }
    }
    doc
}

/// Joining an account (no base yet) takes the account's settings; later both sides merge.
pub fn merge_settings(base: Option<&Value>, local: &Value, remote: &Value) -> Value {
    match base {
        None => remote.clone(),
        Some(_) => merge_value(base, local, remote),
    }
}

/// Puts merged synced settings back, keeping this device's own keys.
pub fn apply_settings(local_full: &Value, merged: &Value) -> Value {
    let mut out = merged.clone();
    if let (Some(o), Some(l)) = (out.as_object_mut(), local_full.as_object()) {
        for k in LOCAL_SETTINGS {
            match l.get(*k) {
                Some(v) => o.insert((*k).to_string(), v.clone()),
                None => o.remove(*k),
            };
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn t(id: &str) -> Value {
        json!({ "id": id, "title": id })
    }

    #[test]
    fn favorites_keep_both_sides_changes() {
        let base = json!({ "favorites": [t("a"), t("b")] });
        let local = json!({ "favorites": [t("c"), t("a"), t("b")] }); // liked c here
        let remote = json!({ "favorites": [t("d"), t("a")] }); // liked d, unliked b on the phone
        let m = merge_library(Some(&base), &local, &remote);
        let ids: Vec<_> = m["favorites"].as_array().unwrap().iter().map(|v| v["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["d", "c", "a"]);
    }

    #[test]
    fn first_sync_is_a_union() {
        let local = json!({ "favorites": [t("a")], "playlists": [], "history": [], "searchHistory": ["x"] });
        let remote = json!({ "favorites": [t("b")], "playlists": [], "history": [], "searchHistory": ["X", "y"] });
        let m = merge_library(None, &local, &remote);
        assert_eq!(m["favorites"].as_array().unwrap().len(), 2);
        assert_eq!(m["searchHistory"], json!(["y", "x"]));
    }

    #[test]
    fn playlist_tracks_merge_and_rename_wins_where_changed() {
        let pl = |name: &str, ids: &[&str]| json!({ "id": "p1", "name": name, "tracks": ids.iter().map(|i| t(i)).collect::<Vec<_>>() });
        let base = json!({ "playlists": [pl("Mix", &["a"])] });
        let local = json!({ "playlists": [pl("Mix", &["a", "b"])] });
        let remote = json!({ "playlists": [pl("Road", &["c", "a"])] });
        let m = merge_library(Some(&base), &local, &remote);
        assert_eq!(m["playlists"][0]["name"], "Road");
        let ids: Vec<_> = m["playlists"][0]["tracks"].as_array().unwrap().iter().map(|v| v["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["c", "a", "b"]);
    }

    #[test]
    fn deleted_playlist_stays_deleted_unless_edited_here() {
        let p = |id: &str, name: &str| json!({ "id": id, "name": name, "tracks": [] });
        let base = json!({ "playlists": [p("p1", "One"), p("p2", "Two")] });
        let local = json!({ "playlists": [p("p1", "One"), p("p2", "Two!")] });
        let remote = json!({ "playlists": [] });
        let m = merge_library(Some(&base), &local, &remote);
        let names: Vec<_> = m["playlists"].as_array().unwrap().iter().map(|v| v["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["Two!"]);
    }

    #[test]
    fn a_cleared_history_stays_cleared() {
        let h = |id: &str, at: i64| json!({ "track": { "id": id }, "playedAt": at });
        let ids = |m: &Value| m["history"].as_array().unwrap().iter().map(|v| v["track"]["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        let base = json!({ "history": [h("b", 2), h("a", 1)] });
        let none = json!({ "history": [] });
        // The other device played c, and a once more.
        let theirs = json!({ "history": [h("a", 5), h("c", 4), h("b", 2)] });
        assert_eq!(ids(&merge_library(Some(&base), &none, &theirs)), ["a", "c"]);
        assert_eq!(ids(&merge_library(Some(&base), &theirs, &none)), ["a", "c"]);
        assert!(ids(&merge_library(Some(&base), &none, &base)).is_empty());
    }

    #[test]
    fn a_playlist_deleted_here_and_changed_there_is_kept() {
        let p = |n: &str| json!({ "playlists": [{ "id": "p", "name": n, "tracks": [] }] });
        let none = json!({ "playlists": [] });
        assert_eq!(merge_library(Some(&p("x")), &none, &p("y"))["playlists"][0]["name"], "y");
        assert!(merge_library(Some(&p("x")), &none, &p("x"))["playlists"].as_array().unwrap().is_empty());
    }

    #[test]
    fn history_is_union_newest_first() {
        let h = |id: &str, at: i64| json!({ "track": t(id), "playedAt": at });
        let m = merge_library(None, &json!({ "history": [h("a", 3), h("b", 1)] }), &json!({ "history": [h("b", 4), h("c", 2)] }));
        let ids: Vec<_> = m["history"].as_array().unwrap().iter().map(|v| v["track"]["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["b", "a", "c"]);
    }

    #[test]
    fn settings_merge_per_key_and_keep_device_keys() {
        let base = json!({ "theme": "obsidian-glass", "language": "ru", "equalizer": { "preset": "flat", "bassBoost": 0 } });
        let local = json!({ "theme": "emerald-classic", "language": "ru", "equalizer": { "preset": "flat", "bassBoost": 4 } });
        let remote = json!({ "theme": "obsidian-glass", "language": "en", "equalizer": { "preset": "rock", "bassBoost": 0 } });
        let m = merge_settings(Some(&base), &local, &remote);
        assert_eq!(m, json!({ "theme": "emerald-classic", "language": "en", "equalizer": { "preset": "rock", "bassBoost": 4 } }));

        let full = json!({ "theme": "x", "hotkeys": { "playPause": "F9" }, "syncKey": "k" });
        assert_eq!(settings_doc(&full), json!({ "theme": "x" }));
        let back = apply_settings(&full, &json!({ "theme": "y", "hotkeys": { "playPause": "other" } }));
        assert_eq!(back, json!({ "theme": "y", "hotkeys": { "playPause": "F9" }, "syncKey": "k" }));
    }

    #[test]
    fn joining_takes_account_settings() {
        assert_eq!(merge_settings(None, &json!({ "theme": "a" }), &json!({ "theme": "b" })), json!({ "theme": "b" }));
    }
}
