//! Signing in to the Supabase project with GitHub: Supabase Auth's PKCE flow in the
//! user's normal browser (where they are already signed in), redirected back to 127.0.0.1.
//! Only the refresh token is kept on disk, encrypted for this Windows user.

use super::Config;
use base64::Engine;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

pub const REDIRECT_PORT: u16 = 43822;
pub const REDIRECT_URI: &str = "http://127.0.0.1:43822/callback";
/// Phones: the browser hands the sign-in back to the app through this link (tauri.conf.json
/// plugins.deep-link). It must be listed in Supabase → Authentication → URL Configuration.
pub const MOBILE_REDIRECT_URI: &str = "vanishsound://auth-callback";

/// The sign-in waiting for its vanishsound:// redirect (phones).
static PENDING_LINK: std::sync::Mutex<Option<oneshot::Sender<Url>>> = std::sync::Mutex::new(None);

/// A vanishsound:// link opened the app: hand it to the sign-in waiting for it.
#[cfg_attr(not(mobile), allow(dead_code))]
pub fn on_deep_link(url: Url) {
    if url.scheme() == "vanishsound" && url.host_str() == Some("auth-callback") {
        if let Some(tx) = PENDING_LINK.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = tx.send(url);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Saved {
    pub user_id: String,
    pub email: String,
    pub refresh_token: String,
    /// The project (its URL) that issued the session. A session is only good there: after
    /// the project changes it is dropped instead of failing every refresh.
    #[serde(default)]
    pub project: String,
}

/// A fresh token pair from Supabase Auth.
pub struct Tokens {
    pub saved: Saved,
    pub access_token: String,
    pub expires_in: u64,
}

fn path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("sync-session.bin"))
}

/// The saved session for `project`; one from another project (or from before sessions
/// named their project) is deleted, so the user simply shows as signed out.
pub fn load(app: &AppHandle, project: &str) -> Option<Saved> {
    let raw = fs::read(path(app)?).ok()?;
    let saved: Saved = serde_json::from_slice(&crate::import::tokens::unprotect(&raw)?).ok()?;
    if saved.project != project {
        forget(app);
        return None;
    }
    Some(saved)
}

pub fn save(app: &AppHandle, s: &Saved) -> Result<(), String> {
    let p = path(app).ok_or("no data folder")?;
    let json = serde_json::to_vec(s).map_err(|e| e.to_string())?;
    fs::write(p, crate::import::tokens::protect(&json)?).map_err(|e| e.to_string())
}

pub fn forget(app: &AppHandle) {
    if let Some(p) = path(app) {
        let _ = fs::remove_file(p);
    }
}

fn base64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// The text of a Supabase Auth error answer.
fn auth_error(status: reqwest::StatusCode, body: &Value) -> String {
    let msg = ["error_description", "msg", "message", "error"].iter().find_map(|k| body.get(*k).and_then(Value::as_str));
    format!("Supabase Auth {}: {}", status.as_u16(), msg.unwrap_or("unknown error"))
}

async fn token_request(cfg: &Config, grant: &str, body: Value) -> Result<Tokens, (bool, String)> {
    let res = reqwest::Client::new()
        .post(format!("{}/auth/v1/token?grant_type={grant}", cfg.url))
        .header("apikey", &cfg.key)
        .json(&body)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| (false, format!("Supabase is unreachable: {e}")))?;
    let status = res.status();
    let data: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        // 4xx: the code or refresh token is no longer valid; sign in again
        return Err((status.is_client_error() && status.as_u16() != 429, auth_error(status, &data)));
    }
    let s = |p: &str| data.pointer(p).and_then(Value::as_str).unwrap_or("").to_string();
    let tokens = Tokens {
        saved: Saved {
            user_id: s("/user/id"),
            email: s("/user/email"),
            refresh_token: s("/refresh_token"),
            project: cfg.url.clone(),
        },
        access_token: s("/access_token"),
        expires_in: data.get("expires_in").and_then(Value::as_u64).unwrap_or(3600),
    };
    if tokens.access_token.is_empty() || tokens.saved.refresh_token.is_empty() || tokens.saved.user_id.is_empty() {
        return Err((false, "Supabase Auth returned no session".into()));
    }
    Ok(tokens)
}

/// New access token; `Err((true, _))` means the refresh token was rejected (signed out).
pub async fn refresh(cfg: &Config, refresh_token: &str) -> Result<Tokens, (bool, String)> {
    token_request(cfg, "refresh_token", json!({ "refresh_token": refresh_token })).await
}

/// Opens GitHub sign-in in the browser and waits (up to 5 minutes, or until `cancel`) for it.
pub async fn sign_in(app: &AppHandle, cfg: &Config, cancel: oneshot::Receiver<()>) -> Result<Tokens, String> {
    use tauri_plugin_opener::OpenerExt;
    let mut raw = [0u8; 48];
    getrandom::fill(&mut raw).map_err(|e| e.to_string())?;
    let verifier = base64url(&raw);
    let challenge = base64url(&Sha256::digest(verifier.as_bytes()));

    if cfg!(any(target_os = "android", target_os = "ios")) {
        return sign_in_by_link(app, cfg, cancel, &verifier, &challenge).await;
    }

    // A sign-in that was just cancelled may still hold the port for a moment.
    let mut listener = None;
    for _ in 0..20 {
        match tokio::net::TcpListener::bind(("127.0.0.1", REDIRECT_PORT)).await {
            Ok(l) => {
                listener = Some(l);
                break;
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
        }
    }
    let listener = listener.ok_or(format!("Порт {REDIRECT_PORT} занят другой программой"))?;

    let mut auth = Url::parse(&format!("{}/auth/v1/authorize", cfg.url)).map_err(|e| e.to_string())?;
    auth.query_pairs_mut()
        .append_pair("provider", "github")
        .append_pair("redirect_to", REDIRECT_URI)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "s256")
        // Supabase passes it on to GitHub: ask which account, instead of silently reusing the
        // one the browser is signed in to (so another account can be chosen).
        .append_pair("prompt", "select_account");
    app.opener().open_url(auth.as_str(), None::<&str>).map_err(|e| e.to_string())?;

    let wait = crate::loopback::wait_redirect(&listener, "/callback", |u| {
        if crate::loopback::param(u, "code").is_some() {
            "Вход выполнен — можно вернуться в Vanish Sound"
        } else {
            "Вход отменён"
        }
        .to_string()
    });
    let url = tokio::select! {
        r = tokio::time::timeout(Duration::from_secs(300), wait) => r.map_err(|_| "Время ожидания входа истекло".to_string())??,
        _ = cancel => return Err("Вход отменён".into()),
    };
    let Some(code) = crate::loopback::param(&url, "code") else {
        let why = crate::loopback::param(&url, "error_description").or_else(|| crate::loopback::param(&url, "error"));
        return Err(why.unwrap_or_else(|| "Вход отменён".into()));
    };
    token_request(cfg, "pkce", json!({ "auth_code": code, "code_verifier": verifier })).await.map_err(|(_, e)| e)
}

#[cfg_attr(not(mobile), allow(dead_code))]
fn authorize_url(cfg: &Config, redirect: &str, challenge: &str) -> Result<Url, String> {
    let mut auth = Url::parse(&format!("{}/auth/v1/authorize", cfg.url)).map_err(|e| e.to_string())?;
    auth.query_pairs_mut()
        .append_pair("provider", "github")
        .append_pair("redirect_to", redirect)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "s256")
        .append_pair("prompt", "select_account");
    Ok(auth)
}

/// Phones: the same PKCE sign-in, redirected back to the app as vanishsound://auth-callback.
#[cfg_attr(not(mobile), allow(dead_code))]
async fn sign_in_by_link(
    app: &AppHandle,
    cfg: &Config,
    cancel: oneshot::Receiver<()>,
    verifier: &str,
    challenge: &str,
) -> Result<Tokens, String> {
    use tauri_plugin_opener::OpenerExt;
    let (tx, rx) = oneshot::channel();
    *PENDING_LINK.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
    let auth = authorize_url(cfg, MOBILE_REDIRECT_URI, challenge)?;
    app.opener().open_url(auth.as_str(), None::<&str>).map_err(|e| e.to_string())?;
    let url = tokio::select! {
        r = tokio::time::timeout(Duration::from_secs(300), rx) => match r {
            Ok(Ok(url)) => url,
            Ok(Err(_)) => return Err("Вход отменён".into()),
            Err(_) => {
                PENDING_LINK.lock().unwrap_or_else(|e| e.into_inner()).take();
                return Err("Время ожидания входа истекло".into());
            }
        },
        _ = cancel => {
            PENDING_LINK.lock().unwrap_or_else(|e| e.into_inner()).take();
            return Err("Вход отменён".into());
        }
    };
    let Some(code) = crate::loopback::param(&url, "code") else {
        let why = crate::loopback::param(&url, "error_description").or_else(|| crate::loopback::param(&url, "error"));
        return Err(why.unwrap_or_else(|| "Вход отменён".into()));
    };
    token_request(cfg, "pkce", json!({ "auth_code": code, "code_verifier": verifier })).await.map_err(|(_, e)| e)
}

/// Ends the session on the server too (best effort: signing out works offline).
pub async fn sign_out(cfg: &Config, access_token: &str) {
    let _ = reqwest::Client::new()
        .post(format!("{}/auth/v1/logout?scope=local", cfg.url))
        .header("apikey", &cfg.key)
        .bearer_auth(access_token)
        .timeout(Duration::from_secs(10))
        .send()
        .await;
}
