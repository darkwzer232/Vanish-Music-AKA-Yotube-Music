//! JSON documents on disk (settings, library). Written atomically: temp file, then rename,
//! so a crash mid-write never leaves a half-written library behind.

use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

/// Only these documents may be read or written from the UI.
const DOCUMENTS: &[&str] = &["settings", "library"];

pub struct Store {
    dir: PathBuf,
    lock: Mutex<()>,
}

impl Store {
    pub fn new(dir: PathBuf) -> std::io::Result<Self> {
        fs::create_dir_all(&dir)?;
        Ok(Self { dir, lock: Mutex::new(()) })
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
        let _g = self.lock.lock().map_err(|e| e.to_string())?;
        match fs::read(&path) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn set(&self, name: &str, value: &Value) -> Result<(), String> {
        let path = self.path(name)?;
        let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
        let _g = self.lock.lock().map_err(|e| e.to_string())?;
        let tmp = path.with_extension("json.tmp");
        let mut f = fs::File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(&bytes).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
        drop(f);
        fs::rename(&tmp, &path).map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub fn store_get(store: tauri::State<'_, Store>, name: String) -> Result<Option<Value>, String> {
    store.get(&name)
}

#[tauri::command]
pub fn store_set(store: tauri::State<'_, Store>, name: String, value: Value) -> Result<(), String> {
    store.set(&name, &value)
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
    }
}