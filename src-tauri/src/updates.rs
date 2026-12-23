//! "Is there a newer release?" from the GitHub API, and installing it.
//! Windows: the Tauri updater (latest.json in the release, signed with the project's key).
//! Android: the APK of the release; Android itself refuses one signed with another key.

use serde::Serialize;
use serde_json::Value;
use std::time::Duration;
use tauri::AppHandle;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    current_version: String,
    latest_version: String,
    has_update: bool,
    release_url: String,
    release_notes: String,
    published_at: Option<String>,
}

/// Numeric comparison of the first three dot-separated parts ("1.10.0" > "1.9.3").
pub fn compare_semver(a: &str, b: &str) -> std::cmp::Ordering {
    let parts = |s: &str| -> Vec<u64> {
        s.split('.').map(|p| p.chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap_or(0)).collect()
    };
    let (pa, pb) = (parts(a), parts(b));
    (0..3).map(|i| pa.get(i).unwrap_or(&0).cmp(pb.get(i).unwrap_or(&0))).find(|o| o.is_ne()).unwrap_or(std::cmp::Ordering::Equal)
}

/// `owner/name` with surrounding slashes removed; None when it is not one.
pub fn clean_repo(raw: &str) -> Option<String> {
    let repo = raw.trim().trim_matches('/');
    let mut parts = repo.split('/');
    let ok = |s: Option<&str>| s.is_some_and(|s| !s.is_empty() && s != "." && s != ".." && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)));
    (ok(parts.next()) && ok(parts.next()) && parts.next().is_none()).then(|| repo.to_string())
}

pub fn from_release(current: &str, rel: &Value) -> UpdateInfo {
    let s = |k: &str| rel.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let tag = s("tag_name");
    let latest = tag.strip_prefix(['v', 'V']).unwrap_or(&tag).to_string();
    let latest = if latest.is_empty() { current.to_string() } else { latest };
    UpdateInfo {
        has_update: latest != current && compare_semver(&latest, current).is_gt(),
        current_version: current.to_string(),
        latest_version: latest,
        release_url: s("html_url"),
        release_notes: s("body"),
        published_at: rel.get("published_at").and_then(Value::as_str).map(str::to_string),
    }
}

#[tauri::command]
pub async fn check_updates(app: AppHandle, repo: String) -> Result<UpdateInfo, String> {
    let current = app.package_info().version.to_string();
    let Some(repo) = clean_repo(&repo) else {
        return Ok(UpdateInfo {
            latest_version: current.clone(),
            current_version: current,
            has_update: false,
            release_url: String::new(),
            release_notes: "GitHub repository is not configured yet.".into(),
            published_at: None,
        });
    };
    let res = reqwest::Client::new()
        .get(format!("https://api.github.com/repos/{repo}/releases/latest"))
        .header("User-Agent", "VanishSound-Updater/1.1")
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("GitHub is unreachable: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("GitHub API HTTP {}", res.status().as_u16()));
    }
    let rel: Value = res.json().await.map_err(|e| e.to_string())?;
    Ok(from_release(&current, &rel))
}

fn progress(app: &AppHandle, done: u64, total: u64) {
    use tauri::Emitter;
    let share = if total > 0 { (done as f64 / total as f64).min(1.0) } else { 0.0 };
    let _ = app.emit_to("main", "update-progress", share);
}

/// Downloads and installs the newest release. On success the app is replaced and restarts.
#[cfg(desktop)]
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    let update = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    let update = update.ok_or("Уже установлена последняя версия")?;
    let (handle, mut done) = (app.clone(), 0u64);
    update
        .download_and_install(
            move |chunk, total| {
                done += chunk as u64;
                progress(&handle, done, total.unwrap_or(0));
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    app.restart()
}

#[cfg(mobile)]
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    use std::io::Write;
    use tauri::Manager;
    let http = reqwest::Client::builder()
        .user_agent("VanishSound-Updater/1.1")
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let rel: Value = http
        .get(format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("GitHub недоступен: {e}"))?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    if !from_release(&app.package_info().version.to_string(), &rel).has_update {
        return Err("Уже установлена последняя версия".into());
    }
    let apk = android_asset(&rel).ok_or("В этом выпуске нет APK")?;
    let mut res = http.get(&apk.url).send().await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("update.apk");
    let mut file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    let (mut hash, mut done) = (Sha256::new(), 0u64);
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        hash.update(&chunk);
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        done += chunk.len() as u64;
        progress(&app, done, apk.size);
    }
    drop(file);
    let got: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if done != apk.size || apk.sha256.is_some_and(|want| want != got) {
        let _ = std::fs::remove_file(&path);
        return Err("Файл скачался с ошибкой, попробуйте ещё раз".into());
    }
    crate::ytm::host::install_apk(&app, &path.to_string_lossy());
    Ok(())
}

/// Updates come from here only, whatever repository the settings name.
#[cfg_attr(desktop, allow(dead_code))]
const REPO: &str = "darkwzer232/Vanish-Music-AKA-Youtube-Music";

#[derive(Debug, PartialEq)]
#[cfg_attr(desktop, allow(dead_code))]
struct Asset {
    url: String,
    size: u64,
    sha256: Option<String>,
}

#[cfg_attr(desktop, allow(dead_code))]
fn android_asset(rel: &Value) -> Option<Asset> {
    // The owner only: GitHub answers with the repository's present name, which can change.
    let owner = REPO.split('/').next()?;
    let ours = |u: &str| {
        tauri::Url::parse(u).is_ok_and(|u| {
            let p: Vec<&str> = u.path().split('/').collect();
            u.scheme() == "https" && u.host_str() == Some("github.com") && p.len() == 7 && p[1] == owner && p[3..5] == ["releases", "download"]
        })
    };
    rel.get("assets")?.as_array()?.iter().find_map(|a| {
        let s = |k: &str| a.get(k).and_then(Value::as_str);
        let url = s("browser_download_url").filter(|u| ours(u))?;
        s("name").filter(|n| n.ends_with("-android.apk"))?;
        Some(Asset {
            url: url.into(),
            size: a.get("size")?.as_u64()?,
            sha256: s("digest").and_then(|d| d.strip_prefix("sha256:")).map(str::to_ascii_lowercase),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn semver_order() {
        assert!(compare_semver("1.10.0", "1.9.3").is_gt());
        assert!(compare_semver("1.2.3", "1.2.3").is_eq());
        assert!(compare_semver("1.2", "1.2.1").is_lt());
        assert!(compare_semver("2.0.0-beta", "1.9.9").is_gt());
    }

    #[test]
    fn picks_the_apk_of_this_project_only() {
        let base = format!("https://github.com/{REPO}/releases/download/v2.0.16/");
        let rel = json!({ "assets": [
            { "name": "latest.json", "size": 1, "browser_download_url": format!("{base}latest.json") },
            { "name": "Vanish-Sound-2.0.16-android.apk", "size": 9, "digest": "sha256:AB", "browser_download_url": format!("{base}Vanish-Sound-2.0.16-android.apk") },
        ]});
        assert_eq!(android_asset(&rel).unwrap(), Asset { url: format!("{base}Vanish-Sound-2.0.16-android.apk"), size: 9, sha256: Some("ab".into()) });
        let other = json!({ "assets": [{ "name": "x-android.apk", "size": 9, "browser_download_url": "https://evil.example/x-android.apk" }] });
        assert_eq!(android_asset(&other), None);
        // The repository may be renamed again; another owner is never accepted.
        let at = |u: &str| json!({ "assets": [{ "name": "x-android.apk", "size": 9, "browser_download_url": u }] });
        assert!(android_asset(&at("https://github.com/darkwzer232/New-Name/releases/download/v3/x-android.apk")).is_some());
        assert_eq!(android_asset(&at("https://github.com/darkwzer232-evil/r/releases/download/v3/x-android.apk")), None);
        assert_eq!(android_asset(&at("https://github.com/darkwzer232/x/releases/download/../../../../evil/r/releases/download/v3/x-android.apk")), None);
    }

    #[test]
    fn repo_names() {
        assert_eq!(clean_repo(" /darkwzer232/Vanish-Music-AKA-Youtube-Music/ ").as_deref(), Some("darkwzer232/Vanish-Music-AKA-Youtube-Music"));
        assert_eq!(clean_repo("noslash"), None);
        assert_eq!(clean_repo("a/b/c"), None);
        assert_eq!(clean_repo("a/../b"), None);
        assert_eq!(clean_repo("../.."), None);
        assert_eq!(clean_repo("a/b?x=1"), None);
    }

    #[test]
    fn release_to_update_info() {
        let rel = json!({ "tag_name": "v1.4.0", "html_url": "https://github.com/o/r/releases/tag/v1.4.0", "body": "notes", "published_at": "2026-12-01T00:00:00Z" });
        let info = from_release("1.3.0", &rel);
        assert!(info.has_update);
        assert_eq!(info.latest_version, "1.4.0");
        assert!(!from_release("1.4.0", &rel).has_update);
        assert!(!from_release("1.5.0", &rel).has_update);
    }
}
