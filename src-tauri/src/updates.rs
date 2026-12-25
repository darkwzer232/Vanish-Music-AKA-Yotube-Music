//! "Is there a newer release?" from the GitHub API. Port of checkGithubUpdates in electron/main.ts:
//! it only reports the release; the user downloads it from the release page.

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
    fn repo_names() {
        assert_eq!(clean_repo(" /darkwzer232/Vanish-Music-AKA-Yotube-Music/ ").as_deref(), Some("darkwzer232/Vanish-Music-AKA-Yotube-Music"));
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
