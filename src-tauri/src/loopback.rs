//! The browser half of an OAuth sign-in: a one-shot page on 127.0.0.1 that receives the redirect.

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use reqwest::Url;

/// Waits for the browser to open `path` on this listener, answers with a small page whose
/// text `page` picks from the URL, and returns that URL. Other paths (favicon...) get a 404.
pub async fn wait_redirect(listener: &TcpListener, path: &str, page: impl Fn(&Url) -> String) -> Result<Url, String> {
    loop {
        let (mut sock, _) = listener.accept().await.map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; 8192];
        // A connection that sends nothing (browser preconnect) must not block the next one.
        let n = match tokio::time::timeout(std::time::Duration::from_secs(3), sock.read(&mut buf)).await {
            Ok(Ok(n)) => n,
            _ => continue,
        };
        let head = String::from_utf8_lossy(&buf[..n]);
        // Background requests of some web page (an image, fetch): only a real visit counts.
        let lower = head.to_ascii_lowercase();
        if !is_visit(&lower) {
            continue;
        }
        let target = head.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("/");
        let url = match Url::parse(&format!("http://127.0.0.1{target}")) {
            Ok(u) if u.path() == path => u,
            _ => {
                let _ = sock.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                continue;
            }
        };
        let text = page(&url);
        let body = format!(
            "<html><head><meta charset=\"utf-8\"></head><body style=\"font-family:sans-serif;background:#09090b;color:#eee;display:grid;place-items:center;height:100vh\"><h2>{text}</h2></body></html>"
        );
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = sock.write_all(resp.as_bytes()).await;
        return Ok(url);
    }
}

/// The browser says what a request is for; one that says nothing is let through.
fn is_visit(head: &str) -> bool {
    let says = |name: &str, want: &str| head.lines().find_map(|l| l.strip_prefix(name)).is_none_or(|v| v.trim() == want);
    says("sec-fetch-mode:", "navigate") && says("sec-fetch-dest:", "document")
}

#[cfg(test)]
mod visit_tests {
    #[test]
    fn only_a_page_visit_ends_the_wait() {
        let req = |mode: &str, dest: &str| format!("get /callback?code=x http/1.1\r\nsec-fetch-mode: {mode}\r\nsec-fetch-dest: {dest}\r\n\r\n");
        assert!(super::is_visit(&req("navigate", "document")));
        assert!(!super::is_visit(&req("navigate", "iframe")));
        assert!(!super::is_visit(&req("no-cors", "image")));
        assert!(super::is_visit("get /callback?code=x http/1.1\r\nhost: 127.0.0.1\r\n\r\n"));
    }
}

/// A query parameter of the redirect.
pub fn param(url: &Url, key: &str) -> Option<String> {
    url.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned())
}
