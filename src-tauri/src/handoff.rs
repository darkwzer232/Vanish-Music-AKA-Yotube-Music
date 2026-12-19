//! Moving the YouTube Music sign-in from the computer to the phone. Google refuses sign-in
//! inside apps on phones, so the computer (signed in) hands its session over:
//!
//! 1. Windows: `handoff_send` makes a one-time code, encrypts the music.youtube.com cookies
//!    with a key derived from it (PBKDF2 + AES-256-GCM) and stores the ciphertext in
//!    `login_handoff` for 10 minutes (signed-in sync user, own rows only).
//! 2. Android: `handoff_receive` takes the code, claims the row through
//!    `claim_login_handoff` (deletes it, no sign-in needed: the row id is derived from the
//!    code), decrypts, and sets the cookies on the player page.
//!
//! The server only ever holds ciphertext; without the code it is useless. See
//! supabase/schema.sql for the table and the function.

use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tauri::AppHandle;

/// Crockford base32: no I, L, O, U, so the code reads back without mistakes.
const ALPHABET: &[u8] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LEN: usize = 10; // 50 bits
const ROUNDS: u32 = 120_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Cookie {
    pub name: String,
    pub value: String,
    /// "" or a host ("music.youtube.com"); a leading dot means the domain and its subdomains.
    #[serde(default)]
    pub domain: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub secure: bool,
    #[serde(default)]
    pub http_only: bool,
    /// Unix seconds; 0 = session cookie.
    #[serde(default)]
    pub expires: i64,
}

fn new_code() -> Result<String, String> {
    let mut raw = [0u8; CODE_LEN];
    getrandom::fill(&mut raw).map_err(|e| e.to_string())?;
    Ok(raw.iter().map(|b| ALPHABET[(*b & 31) as usize] as char).collect())
}

/// What the user typed, as the code: case, spaces and dashes ignored, O→0 and I/L→1.
pub fn normalize(typed: &str) -> Option<String> {
    let code: String = typed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            c => c,
        })
        .collect();
    (code.len() == CODE_LEN && code.bytes().all(|b| ALPHABET.contains(&b))).then_some(code)
}

/// "ABCDE-FGHJK": easier to read and type.
fn pretty(code: &str) -> String {
    format!("{}-{}", &code[..5], &code[5..])
}

/// Row id and encryption key, both from the code (the id reveals nothing about the key).
/// Both come from one slow PBKDF2 output, so the public row id gives no fast way to test
/// guesses of the code: key = first 32 bytes, id = SHA-256 of the last 32.
fn derive(code: &str) -> (String, [u8; 32]) {
    let mut out = [0u8; 64];
    pbkdf2::pbkdf2_hmac::<Sha256>(code.as_bytes(), b"vanish-handoff-key", ROUNDS, &mut out);
    let mut key = [0u8; 32];
    key.copy_from_slice(&out[..32]);
    let id = Sha256::digest(&out[32..]);
    let id = id.iter().map(|b| format!("{b:02x}")).collect();
    (id, key)
}

fn seal(key: &[u8; 32], plain: &[u8]) -> Result<String, String> {
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|e| e.to_string())?;
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| e.to_string())?;
    let ct = cipher.encrypt(Nonce::from_slice(&nonce), plain).map_err(|_| "encryption failed".to_string())?;
    let mut out = nonce.to_vec();
    out.extend(ct);
    Ok(base64::engine::general_purpose::STANDARD.encode(out))
}

fn open(key: &[u8; 32], sealed: &str) -> Result<Vec<u8>, String> {
    let raw = base64::engine::general_purpose::STANDARD.decode(sealed.trim()).map_err(|e| e.to_string())?;
    if raw.len() < 13 {
        return Err("damaged data".into());
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| e.to_string())?;
    cipher.decrypt(Nonce::from_slice(&raw[..12]), &raw[12..]).map_err(|_| "wrong code".into())
}

fn http() -> reqwest::Client {
    reqwest::Client::builder().timeout(std::time::Duration::from_secs(20)).build().unwrap_or_default()
}

/// Windows: put the sign-in up for the phone. Returns the code to show.
#[tauri::command]
pub async fn handoff_send(app: AppHandle) -> Result<String, String> {
    let cookies = crate::ytm::export_cookies(&app);
    if !cookies.iter().any(|c| c.name == "SAPISID" || c.name == "__Secure-3PAPISID") {
        return Err("Сначала войдите в аккаунт Google на компьютере".into());
    }
    let cfg = crate::sync::config(&app).ok_or("Синхронизация не настроена")?;
    let token = crate::sync::access_token(&app).await?;
    let plain = serde_json::to_vec(&cookies).map_err(|e| e.to_string())?;
    let (code, id, payload) = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let code = new_code()?;
        let (id, key) = derive(&code);
        let payload = seal(&key, &plain)?;
        Ok((code, id, payload))
    })
    .await
    .map_err(|e| e.to_string())??;
    let res = http()
        .post(format!("{}/rest/v1/login_handoff", cfg.url))
        .header("apikey", &cfg.key)
        .bearer_auth(&token)
        .header("Prefer", "return=minimal")
        .json(&json!({ "id": id, "payload": payload }))
        .send()
        .await
        .map_err(|e| format!("Supabase недоступен: {e}"))?;
    if !res.status().is_success() {
        let status = res.status().as_u16();
        let body = res.text().await.unwrap_or_default();
        return Err(format!("Supabase {status}: {}", body.chars().take(200).collect::<String>()));
    }
    Ok(pretty(&code))
}

/// Android: take the sign-in with the code shown on the computer.
#[tauri::command]
pub async fn handoff_receive(app: AppHandle, code: String) -> Result<(), String> {
    let code = normalize(&code).ok_or("Код — 10 букв и цифр, как на компьютере")?;
    let cfg = crate::sync::config(&app).ok_or("Синхронизация не настроена")?;
    let (id, key) = {
        let code = code.clone();
        tauri::async_runtime::spawn_blocking(move || derive(&code)).await.map_err(|e| e.to_string())?
    };
    let res = http()
        .post(format!("{}/rest/v1/rpc/claim_login_handoff", cfg.url))
        .header("apikey", &cfg.key)
        .json(&json!({ "handoff_id": id }))
        .send()
        .await
        .map_err(|e| format!("Supabase недоступен: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("Supabase {}", res.status().as_u16()));
    }
    let payload: Option<String> = res.json().await.map_err(|e| e.to_string())?;
    let payload = payload.ok_or("Код не найден или устарел (10 минут). Получите новый на компьютере")?;
    let plain = open(&key, &payload)?;
    let cookies: Vec<Cookie> = serde_json::from_slice(&plain).map_err(|e| e.to_string())?;
    crate::ytm::import_cookies(&app, cookies).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_round_trip() {
        let code = new_code().unwrap();
        assert_eq!(normalize(&pretty(&code).to_lowercase()).as_deref(), Some(code.as_str()));
        assert_eq!(normalize("abcde-fghjk").as_deref(), Some("ABCDEFGHJK"));
        assert_eq!(normalize("oooooiiill").as_deref(), Some("0000011111"));
        assert!(normalize("ABCDE").is_none());
        assert!(normalize("ABCDE-FGHJU").is_none());
    }

    #[test]
    fn seal_open() {
        let (_, key) = derive("ABCDEFGHJK");
        let sealed = seal(&key, b"hello").unwrap();
        assert_eq!(open(&key, &sealed).unwrap(), b"hello");
        let (_, other) = derive("ABCDEFGHJM");
        assert!(open(&other, &sealed).is_err());
    }
}
