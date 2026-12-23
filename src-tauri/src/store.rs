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
}

impl Store {
    pub fn new(dir: PathBuf) -> std::io::Result<Self> {
        fs::create_dir_all(&dir)?;
        for name in DOCUMENTS {
            let file = dir.join(format!("{name}.json"));
            if matches!(read(&file), Ok(None)) {
                fs::write(dir.join(format!("{name}.lost")), b"")?;
                // Damaged: the next save overwrites it, so keep what is left.
                if file.exists() {
                    let _ = fs::copy(&file, dir.join(format!("{name}.damaged.json")));
                }
            }
        }
        Ok(Self { dir, lock: Mutex::new(HashMap::new()) })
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

    pub fn set(&self, name: &str, value: &Value) -> Result<(), String> {
        let path = self.path(name)?;
        let mut cache = self.lock.lock().map_err(|e| e.to_string())?;
        cache.remove(name);
        write(&path, value)?;
        cache.insert(name.to_owned(), Some(value.clone()));
        Ok(())
    }

    /// Read, change and write one document with no other write in between (sync merges
    /// remote changes this way). `change` returns None to leave the document as it is.
    pub fn update(&self, name: &str, change: impl FnOnce(Option<Value>) -> Option<Value>) -> Result<(), String> {
        let path = self.path(name)?;
        let mut cache = self.lock.lock().map_err(|e| e.to_string())?;
        let cur = match cache.get(name) {
            Some(v) => v.clone(),
            None => read(&path)?,
        };
        match change(cur) {
            Some(next) => {
                cache.remove(name);
                write(&path, &next)?;
                cache.insert(name.to_owned(), Some(next));
                Ok(())
            }
            None => Ok(()),
        }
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

#[tauri::command]
pub async fn store_get(app: tauri::AppHandle, name: String) -> Result<Option<Value>, String> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || app.state::<Store>().get(&name)).await.map_err(|e| e.to_string())?
}

/// Async, file work on a blocking thread: serialising and syncing a large library must not
/// stall the main thread.
#[tauri::command]
pub async fn store_set(app: tauri::AppHandle, name: String, value: Value) -> Result<(), String> {
    use tauri::Manager;
    let handle = app.clone();
    let name2 = name.clone();
    tauri::async_runtime::spawn_blocking(move || handle.state::<Store>().set(&name2, &value))
        .await
        .map_err(|e| e.to_string())??;
    crate::sync::local_changed(&app, &name);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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