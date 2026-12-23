//! JSON documents on disk (settings, library). Written atomically: temp file, then rename,
//! so a crash mid-write never leaves a half-written library behind.

use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

/// Only these documents may be read or written from the UI.
const DOCUMENTS: &[&str] = &["settings", "library"];

pub struct Store {
    dir: PathBuf,
    /// Serialises access and caches each parsed document: sync and the UI read them often,
    /// and every write goes through here, so the cache never goes stale.
    lock: Mutex<HashMap<String, Option<Value>>>,
    /// Taken only while `lock` is held.
    revs: Mutex<HashMap<String, Revs>>,
}

/// The UI keeps whole documents in memory and saves them whole. When sync changes one, a save
/// made from the copy before that would undo it, so each copy has a number: a save from an older
/// copy is merged instead of written over.
#[derive(Default)]
struct Revs {
    now: u64,
    /// What the UI last had under a number, newest at the end.
    seen: Vec<(u64, Value)>,
    /// The last save: copy number, page, and its count of saves.
    last: (u64, u64, u64),
}

impl Revs {
    fn note(&mut self, rev: u64, value: &Value) {
        self.seen.retain(|(r, _)| *r != rev);
        self.seen.push((rev, value.clone()));
        if self.seen.len() > 4 {
            self.seen.remove(0);
        }
    }
    fn get(&self, rev: u64) -> Option<&Value> {
        self.seen.iter().find(|(r, _)| *r == rev).map(|(_, v)| v)
    }
}

impl Store {
    pub fn new(dir: PathBuf) -> std::io::Result<Self> {
        fs::create_dir_all(&dir)?;
        for name in DOCUMENTS {
            let file = dir.join(format!("{name}.json"));
            let whole = |v: &Value| *name != "library" || (v["favorites"].is_array() && v["playlists"].is_array());
            if matches!(read(&file), Ok(v) if !v.as_ref().is_some_and(whole)) {
                fs::write(dir.join(format!("{name}.lost")), b"")?;
                // Damaged: the next save overwrites it, so keep what is left.
                if file.exists() {
                    let _ = fs::copy(&file, dir.join(format!("{name}.damaged.json")));
                }
            }
        }
        Ok(Self { dir, lock: Mutex::default(), revs: Mutex::default() })
    }

    /// The document was missing or damaged at some start and has not been restored since. The UI
    /// fills it with defaults right away, and sync must not take that for "the user deleted
    /// everything". Survives a restart: the first sync may be days away.
    pub fn is_lost(&self, name: &str) -> bool {
        self.dir.join(format!("{name}.lost")).exists()
    }

    /// Sync brought the server's copy back (or there was none).
    pub fn restored(&self, name: &str) {
        let _ = fs::remove_file(self.dir.join(format!("{name}.lost")));
    }

    fn path(&self, name: &str) -> Result<PathBuf, String> {
        if DOCUMENTS.contains(&name) {
            Ok(self.dir.join(format!("{name}.json")))
        } else {
            Err(format!("unknown document: {name}"))
        }
    }

    pub fn get(&self, name: &str) -> Result<Option<Value>, String> {
        let path = self.path(name)?;
        let mut cache = self.lock.lock().map_err(|e| e.to_string())?;
        if let Some(v) = cache.get(name) {
            return Ok(v.clone());
        }
        let v = read(&path)?;
        cache.insert(name.to_owned(), v.clone());
        Ok(v)
    }

    /// The document and its number, for the UI.
    pub fn get_numbered(&self, name: &str) -> Result<(Option<Value>, u64), String> {
        let path = self.path(name)?;
        let mut cache = self.lock.lock().map_err(|e| e.to_string())?;
        let v = match cache.get(name) {
            Some(v) => v.clone(),
            None => read(&path)?,
        };
        cache.insert(name.to_owned(), v.clone());
        let revs = self.revs.lock().map_err(|e| e.to_string())?;
        Ok((v, revs.get(name).map_or(0, |r| r.now)))
    }

    /// A save from the UI, made from copy number `rev`. Returns the merged document and its new
    /// number when that copy was out of date: the UI has to show it. `order` is the page and its
    /// count of saves: they run on several threads, and one overtaken by a later save of the same
    /// copy is dropped, because the later one holds its changes too.
    pub fn save(&self, name: &str, value: &Value, rev: u64, order: (u64, u64)) -> Result<Option<(Value, u64)>, String> {
        let path = self.path(name)?;
        let mut cache = self.lock.lock().map_err(|e| e.to_string())?;
        let mut revs = self.revs.lock().map_err(|e| e.to_string())?;
        let revs = revs.entry(name.to_owned()).or_default();
        let (last_rev, page, count) = revs.last;
        if last_rev == rev && page == order.0 && order.1 < count {
            return Ok(None);
        }
        let merged = if rev == revs.now {
            None
        } else {
            let cur = match cache.get(name) {
                Some(v) => v.clone(),
                None => read(&path)?,
            };
            cur.map(|cur| crate::sync::rebase(name, revs.get(rev), value, &cur))
        };
        let next = merged.as_ref().unwrap_or(value);
        cache.remove(name);
        write(&path, next)?;
        cache.insert(name.to_owned(), Some(next.clone()));
        revs.note(rev, value);
        revs.last = (rev, order.0, order.1);
        Ok(merged.map(|m| {
            revs.now += 1;
            revs.note(revs.now, &m);
            (m, revs.now)
        }))
    }

    /// Read, change and write one document with no other write in between (sync merges
    /// remote changes this way). `change` returns None to leave the document as it is.
    /// Returns the number of the new copy, which the UI must be given with it.
    pub fn update(&self, name: &str, change: impl FnOnce(Option<Value>) -> Option<Value>) -> Result<Option<u64>, String> {
        let path = self.path(name)?;
        let mut cache = self.lock.lock().map_err(|e| e.to_string())?;
        let cur = match cache.get(name) {
            Some(v) => v.clone(),
            None => read(&path)?,
        };
        let Some(next) = change(cur.clone()) else { return Ok(None) };
        cache.remove(name);
        write(&path, &next)?;
        let mut revs = self.revs.lock().map_err(|e| e.to_string())?;
        let revs = revs.entry(name.to_owned()).or_default();
        if revs.get(revs.now).is_none() {
            revs.note(revs.now, &cur.unwrap_or_else(|| serde_json::json!({})));
        }
        revs.now += 1;
        revs.note(revs.now, &next);
        cache.insert(name.to_owned(), Some(next));
        Ok(Some(revs.now))
    }
}

fn read(path: &std::path::Path) -> Result<Option<Value>, String> {
    match fs::read(path) {
        // Both documents are objects: anything else is as damaged as broken JSON.
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok().filter(Value::is_object)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Atomic write: temp file, flush, rename.
pub fn write(path: &std::path::Path, value: &Value) -> Result<(), String> {
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    let mut f = fs::File::create(&tmp).map_err(|e| e.to_string())?;
    f.write_all(&bytes).map_err(|e| e.to_string())?;
    f.sync_all().map_err(|e| e.to_string())?;
    drop(f);
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// `{ value, rev }`: `rev` goes back with every save made from this copy.
#[tauri::command]
pub async fn store_get(app: tauri::AppHandle, name: String) -> Result<Value, String> {
    use tauri::Manager;
    let (value, rev) = tauri::async_runtime::spawn_blocking(move || app.state::<Store>().get_numbered(&name))
        .await
        .map_err(|e| e.to_string())??;
    Ok(serde_json::json!({ "value": value, "rev": rev }))
}

/// Async, file work on a blocking thread: serialising and syncing a large library must not
/// stall the main thread.
#[tauri::command]
pub async fn store_set(app: tauri::AppHandle, name: String, value: Value, rev: u64, order: (u64, u64)) -> Result<(), String> {
    use tauri::{Emitter, Manager};
    let handle = app.clone();
    let name2 = name.clone();
    let merged = tauri::async_runtime::spawn_blocking(move || handle.state::<Store>().save(&name2, &value, rev, order))
        .await
        .map_err(|e| e.to_string())??;
    if let Some((data, rev)) = merged {
        let _ = app.emit_to("main", "sync-apply", serde_json::json!({ "kind": name, "data": data, "rev": rev }));
    }
    crate::sync::local_changed(&app, &name);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    impl Store {
        fn set(&self, name: &str, value: &Value) -> Result<(), String> {
            let rev = self.get_numbered(name)?.1;
            self.save(name, value, rev, (0, 0)).map(|_| ())
        }
    }

    #[test]
    fn a_save_from_an_old_copy_does_not_undo_sync() {
        let j = |ids: &[&str]| serde_json::json!({ "favorites": ids.iter().map(|i| serde_json::json!({ "id": i })).collect::<Vec<_>>() });
        let ids = |v: &Value| {
            let mut l: Vec<String> = v["favorites"].as_array().unwrap().iter().map(|t| t["id"].as_str().unwrap().into()).collect();
            l.sort();
            l
        };
        let dir = tempfile::tempdir().unwrap();
        let s = Store::new(dir.path().to_path_buf()).unwrap();
        // The file was lost: the UI saved defaults, then sync brought the library back.
        assert!(s.save("library", &j(&[]), 0, (0, 0)).unwrap().is_none());
        assert_eq!(s.update("library", |_| Some(j(&["a", "b"]))).unwrap(), Some(1));
        // Saved before the UI heard of it, with one new song.
        let (merged, rev) = s.save("library", &j(&["c"]), 0, (0, 0)).unwrap().unwrap();
        assert_eq!((ids(&merged), rev), (vec!["a".into(), "b".into(), "c".into()], 2));
        // From the current copy a removal is a removal.
        assert!(s.save("library", &j(&["a"]), 2, (0, 0)).unwrap().is_none());
        assert_eq!(ids(&s.get("library").unwrap().unwrap()), vec!["a"]);
        // Two saves that change places: the later one stays.
        s.save("library", &j(&["a", "x"]), 2, (0, 5)).unwrap();
        s.save("library", &j(&["a"]), 2, (0, 4)).unwrap();
        assert_eq!(ids(&s.get("library").unwrap().unwrap()), vec!["a", "x"]);
        s.save("library", &j(&["a"]), 2, (0, 6)).unwrap();
        // A removal made from an old copy still counts, and keeps what sync added.
        s.update("library", |_| Some(j(&["a", "d"]))).unwrap();
        let (merged, _) = s.save("library", &j(&[]), 2, (0, 7)).unwrap().unwrap();
        assert_eq!(ids(&merged), vec!["d"]);
        // History cleared from an old copy stays cleared; what another device played since is kept.
        let h = |ids: &[&str]| serde_json::json!({ "favorites": [], "history": ids.iter().map(|i| serde_json::json!({ "track": { "id": i }, "playedAt": 1 })).collect::<Vec<_>>() });
        let rev = s.update("library", |_| Some(h(&["a"]))).unwrap().unwrap();
        s.update("library", |_| Some(h(&["b", "a"]))).unwrap();
        let (merged, _) = s.save("library", &h(&[]), rev, (0, 8)).unwrap().unwrap();
        assert_eq!(merged["history"].as_array().unwrap().len(), 1);
        assert_eq!(merged["history"][0]["track"]["id"], "b");
        // Lost settings: the UI's defaults do not win over the ones sync brought back.
        s.update("settings", |_| Some(serde_json::json!({ "language": "en" }))).unwrap();
        let (merged, _) = s.save("settings", &serde_json::json!({ "language": "ru" }), 0, (0, 0)).unwrap().unwrap();
        assert_eq!(merged["language"], "en");
    }

    #[test]
    fn roundtrip_and_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::new(dir.path().to_path_buf()).unwrap();
        assert_eq!(s.get("library").unwrap(), None);
        s.set("library", &serde_json::json!({"favorites": [1]})).unwrap();
        s.set("library", &serde_json::json!({"favorites": [1, 2]})).unwrap();
        assert_eq!(s.get("library").unwrap(), Some(serde_json::json!({"favorites": [1, 2]})));
        assert!(!dir.path().join("library.json.tmp").exists());
    }

    #[test]
    fn rejects_unknown_documents() {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::new(dir.path().to_path_buf()).unwrap();
        assert!(s.get("../secrets").is_err());
        assert!(s.set("tokens", &serde_json::json!({})).is_err());
    }

    #[test]
    fn corrupt_file_reads_as_empty() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("settings.json"), b"{not json").unwrap();
        let s = Store::new(dir.path().to_path_buf()).unwrap();
        assert_eq!(s.get("settings").unwrap(), None);
        // Known as lost even after the UI saved its defaults, and the remains are kept.
        s.set("settings", &serde_json::json!({})).unwrap();
        // ... and after a restart, until sync says otherwise.
        let s = Store::new(dir.path().to_path_buf()).unwrap();
        assert!(s.is_lost("settings") && s.is_lost("library"));
        s.restored("settings");
        assert!(!s.is_lost("settings"));
        assert_eq!(fs::read(dir.path().join("settings.damaged.json")).unwrap(), b"{not json");
        assert!(!Store::new(dir.path().to_path_buf()).unwrap().is_lost("settings"));
    }
}