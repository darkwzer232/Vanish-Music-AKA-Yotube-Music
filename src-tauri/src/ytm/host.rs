//! OS integrations and account sign-in. Playback lives in the main UI.
#[cfg_attr(desktop, allow(dead_code))]
pub struct NowPlaying<'a> {
    pub title: &'a str,
    pub artist: &'a str,
    pub art: &'a str,
    pub playing: bool,
    pub position: f64,
    pub duration: f64,
}

pub use imp::*;

#[cfg(desktop)]
mod imp {
    use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

    pub struct Page(WebviewWindow);

    pub fn page(app: &AppHandle) -> Option<Page> {
        app.get_webview_window("main").map(Page)
    }

    // Only opened on an explicit login request. No injected scripts or Tauri permissions.
    pub fn login(app: &AppHandle, url: Url) -> tauri::Result<()> {
        if let Some(w) = app.get_webview_window("ytm-login") {
            return w.set_focus();
        }
        let win = WebviewWindowBuilder::new(app, "ytm-login", WebviewUrl::External(url))
            .title("YouTube Music — Vanish Sound Beta")
            .inner_size(900.0, 700.0)
            .on_navigation(|url| url.scheme() == "https")
            .build()?;
        let handle = app.clone();
        win.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                let app = handle.clone();
                std::thread::spawn(move || super::super::finish_login(&app));
            }
        });
        Ok(())
    }

    pub fn now_playing(app: &AppHandle, np: super::NowPlaying<'_>) {
        #[cfg(windows)]
        crate::smtc::update(app, np);
        #[cfg(not(windows))]
        let _ = (app, np);
    }

    impl Page {
        /// Call off the main thread: cookie reads block it on Windows.
        pub fn cookies(&self, url: Url) -> Vec<(String, String)> {
            self.0
                .cookies_for_url(url)
                .map(|list| list.iter().map(|c| (c.name().to_owned(), c.value().to_owned())).collect())
                .unwrap_or_default()
        }

        /// Every cookie with its attributes, for the sign-in handoff to the phone.
        pub fn full_cookies(&self, url: Url) -> Vec<crate::handoff::Cookie> {
            self.0
                .cookies_for_url(url)
                .map(|list| {
                    list.iter()
                        .map(|c| crate::handoff::Cookie {
                            name: c.name().to_owned(),
                            value: c.value().to_owned(),
                            domain: c.domain().unwrap_or_default().to_owned(),
                            path: c.path().unwrap_or("/").to_owned(),
                            secure: c.secure().unwrap_or(false),
                            http_only: c.http_only().unwrap_or(false),
                            expires: c.expires_datetime().map(|t| t.unix_timestamp()).unwrap_or(0),
                        })
                        .collect()
                })
                .unwrap_or_default()
        }


        pub fn clear_data(&self) -> Result<(), String> {
            // The login shares the main browser profile. Leave app storage intact.
            let cookies = self.0.cookies().map_err(|e| e.to_string())?;
            for cookie in cookies {
                let domain = cookie.domain().unwrap_or("").trim_start_matches('.');
                if ["youtube.com", "google.com"].iter().any(|d| domain == *d || domain.ends_with(&format!(".{d}"))) {
                    self.0.delete_cookie(cookie).map_err(|e| e.to_string())?;
                }
            }
            Ok(())
        }
    }
}

#[cfg(mobile)]
mod imp {
    use serde::Deserialize;
    use serde_json::{json, Value};
    use std::sync::mpsc;
    use std::sync::Mutex;
    use std::time::Duration;
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Manager, Url, Wry};

    /// Name of the thread that runs plugin calls in order (see `worker`).
    const WORKER: &str = "ytmhost-calls";

    /// One plugin call for the worker; `done` gets the answer (None: the call failed).
    struct Job {
        cmd: &'static str,
        payload: Value,
        done: Option<Box<dyn FnOnce(Option<Value>) + Send>>,
    }

    struct Host {
        handle: PluginHandle<Wry>,
        jobs: Mutex<mpsc::Sender<Job>>,
    }

    /// Registers YtmHostPlugin.kt. Its commands get no capability, so only Rust can call them.
    pub fn plugin() -> TauriPlugin<Wry> {
        Builder::new("ytmhost")
            .setup(|app, api| {
                let handle = api.register_android_plugin("com.vanishsound.app", "YtmHostPlugin")?;
                let (tx, rx) = mpsc::channel::<Job>();
                let worker = handle.clone();
                std::thread::Builder::new().name(WORKER.into()).spawn(move || {
                    for job in rx {
                        let res = worker.run_mobile_plugin::<Value>(job.cmd, job.payload).ok();
                        if let Some(done) = job.done {
                            done(res);
                        }
                    }
                })?;
                app.manage(Host { handle, jobs: Mutex::new(tx) });
                Ok(())
            })
            .build()
    }

    #[derive(Clone)]
    pub struct Page(AppHandle);

    fn host(app: &AppHandle) -> Option<tauri::State<'_, Host>> {
        app.try_state::<Host>()
    }

    pub fn page(app: &AppHandle) -> Option<Page> {
        host(app).map(|_| Page(app.clone()))
    }

    /// The plugin answers on Android's UI thread, so never wait for it there. Direct call, for
    /// the read-only state poll (its own thread; order does not matter for it).
    fn call<T: serde::de::DeserializeOwned>(app: &AppHandle, cmd: &str, payload: Value) -> Option<T> {
        host(app)?.handle.run_mobile_plugin::<T>(cmd, payload).ok()
    }

    /// Queue a call on the worker; `done` runs on the worker with the answer.
    fn enqueue(app: &AppHandle, cmd: &'static str, payload: Value, done: Option<Box<dyn FnOnce(Option<Value>) + Send>>) {
        let Some(h) = host(app) else { return };
        let _ = h.jobs.lock().unwrap_or_else(|e| e.into_inner()).send(Job { cmd, payload, done });
    }

    /// Fire and forget, in order with the other calls.
    fn fire(app: &AppHandle, cmd: &'static str, payload: Value) {
        enqueue(app, cmd, payload, None);
    }

    /// Queued call that waits for the answer. Blocks: call off the UI thread.
    fn request<T: serde::de::DeserializeOwned>(app: &AppHandle, cmd: &'static str, payload: Value) -> Option<T> {
        // On the worker itself (from a `done` callback) waiting would deadlock: call directly.
        if std::thread::current().name() == Some(WORKER) {
            return call(app, cmd, payload);
        }
        let (tx, rx) = mpsc::channel();
        enqueue(app, cmd, payload, Some(Box::new(move |res| {
            let _ = tx.send(res);
        })));
        let res = rx.recv().ok().flatten()?;
        serde_json::from_value(res).ok()
    }


    pub fn now_playing(_app: &AppHandle, _np: super::NowPlaying<'_>) {}

    // Only social notifications and installer responses remain in the native queue.
    pub fn watch_actions(app: AppHandle) {
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(1500));
            if let Some(response) = call::<Value>(&app, "state", json!({})) {
                if let Some(actions) = response["actions"].as_array() {
                    for action in actions.iter().filter_map(Value::as_str) {
                        super::super::on_media(&app, action);
                    }
                }
            }
        });
    }

    /// A notification about a friend (notify.rs).
    pub fn notice(app: &AppHandle, notice: Value) {
        fire(app, "notice", notice);
    }

    /// Colour of the system bar icons: dark ones over a light theme.
    pub fn bars(app: &AppHandle, light: bool) {
        fire(app, "bars", json!({ "light": light }));
    }

    /// Hands a downloaded update to Android's installer (updates.rs). Returns once the installer
    /// has its own copy of the file. Blocks: call off the UI thread.
    pub fn install_apk(app: &AppHandle, path: &str) -> Result<(), String> {
        let h = host(app).ok_or("Установщик недоступен")?;
        h.handle.run_mobile_plugin::<Value>("installApk", json!({ "path": path })).map(|_| ()).map_err(|e| e.to_string())
    }

    impl Page {
        pub fn cookies(&self, url: Url) -> Vec<(String, String)> {
            #[derive(Deserialize)]
            struct Res {
                cookies: String,
            }
            let raw = request::<Res>(&self.0, "cookies", json!({ "url": url.as_str() })).map(|r| r.cookies).unwrap_or_default();
            raw.split(';')
                .filter_map(|kv| kv.trim().split_once('='))
                .map(|(k, v)| (k.to_owned(), v.to_owned()))
                .collect()
        }

        /// Sets account cookies: (page URL, Set-Cookie line). Blocks: off the UI thread.
        pub fn set_cookies(&self, cookies: Vec<(String, String)>) -> Result<(), String> {
            let (urls, lines): (Vec<_>, Vec<_>) = cookies.into_iter().unzip();
            request::<Value>(&self.0, "setCookies", json!({ "urls": urls, "lines": lines }))
                .map(|_| ())
                .ok_or_else(|| "cookies not set".to_string())
        }

        pub fn clear_data(&self) -> Result<(), String> {
            request::<Value>(&self.0, "clear", json!({})).map(|_| ()).ok_or_else(|| "Cannot clear cookies".into())
        }
    }
}
