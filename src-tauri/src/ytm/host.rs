//! Where YouTube Music's player page lives. Windows: a hidden WebView window ("ytm").
//! Android: a hidden WebView behind the app's page, owned by YtmHostPlugin.kt (one window
//! only on phones). The player code in mod.rs talks to the page only through `Page`.

use tauri::{AppHandle, Url};

/// What `create` needs: first URL, profile folder (Windows), browser flags (Windows),
/// the agent script run at document start, and the page-loaded callback.
// Some fields are read on one platform only.
#[allow(dead_code)]
pub struct Spec<'a> {
    pub url: Url,
    pub profile: std::path::PathBuf,
    pub browser_args: &'a str,
    pub script: &'a str,
    pub on_ready: fn(&AppHandle, &Url),
    /// Windows only: the user closed the window (sign-in finished or given up).
    pub on_close: fn(&AppHandle),
    /// Android only: a button of the media notification ("play", "pause", "next_track",
    /// "prev_track", "seek:<seconds>").
    pub on_media: fn(&AppHandle, &str),
}

/// What the media notification shows (Android; Windows has its own media controls).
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
    use super::Spec;
    use tauri::webview::PageLoadEvent;
    use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

    const LABEL: &str = "ytm";

    pub struct Page(WebviewWindow);

    pub fn page(app: &AppHandle) -> Option<Page> {
        app.get_webview_window(LABEL).map(Page)
    }

    pub fn create(app: &AppHandle, spec: Spec<'_>) -> tauri::Result<()> {
        if page(app).is_some() {
            return Ok(());
        }
        let on_ready = spec.on_ready;
        let w = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(spec.url))
            .title("YouTube Music — Vanish Sound")
            .inner_size(1024.0, 720.0)
            .visible(false)
            .skip_taskbar(true)
            .data_directory(spec.profile)
            .additional_browser_args(spec.browser_args)
            .initialization_script(spec.script)
            .on_navigation(|url| url.scheme() == "https")
            .on_page_load(move |w, payload| {
                if payload.event() == PageLoadEvent::Finished {
                    on_ready(w.app_handle(), payload.url());
                }
            })
            .build()?;
        // Closing the player window only hides it (it is the sound engine).
        let (handle, win, on_close) = (app.clone(), w.clone(), spec.on_close);
        w.on_window_event(move |e| {
            if let WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                let _ = win.hide();
                let app = handle.clone();
                std::thread::spawn(move || on_close(&app));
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
        pub fn eval(&self, js: String) {
            let _ = self.0.eval(js);
        }

        pub fn eval_with_callback(&self, js: String, done: impl Fn(String) + Send + 'static) {
            let _ = self.0.eval_with_callback(js, move |res| done(res));
        }

        pub fn navigate(&self, url: Url) -> Result<(), String> {
            self.0.navigate(url).map_err(|e| e.to_string())
        }

        pub fn url(&self) -> Option<Url> {
            self.0.url().ok()
        }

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

        /// Show the page as a normal window (Google sign-in) or hide it again.
        pub fn show(&self, visible: bool) -> Result<(), String> {
            if visible {
                let _ = self.0.set_skip_taskbar(false);
                self.0.show().map_err(|e| e.to_string())?;
                let _ = self.0.center();
                let _ = self.0.set_focus();
            } else {
                let _ = self.0.set_skip_taskbar(true);
                let _ = self.0.hide();
            }
            Ok(())
        }

        pub fn clear_data(&self) -> Result<(), String> {
            self.0.clear_all_browsing_data().map_err(|e| e.to_string())
        }
    }
}

#[cfg(mobile)]
mod imp {
    use super::Spec;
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
        /// Plugin calls go through one worker thread, so they run in the order they were made
        /// (pause after play, navigate after clear) and a slow answer cannot pile up threads.
        jobs: Mutex<mpsc::Sender<Job>>,
        /// Last URL seen by the watcher: `url()` must not block (it is read with locks held).
        url: Mutex<Option<Url>>,
        created: Mutex<bool>,
        /// Last notification sent: (track, playing, duration, position, when).
        shown: Mutex<Option<(String, bool, u64, f64, std::time::Instant)>>,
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
                app.manage(Host {
                    handle,
                    jobs: Mutex::new(tx),
                    url: Mutex::new(None),
                    created: Mutex::new(false),
                    shown: Mutex::new(None),
                });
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
        let h = host(app)?;
        let created = *h.created.lock().unwrap_or_else(|e| e.into_inner());
        created.then(|| Page(app.clone()))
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

    #[derive(Deserialize)]
    struct PageState {
        url: String,
        loads: u64,
        #[serde(default)]
        actions: Vec<String>,
        /// What else uses the sound: "call", "music" or "".
        #[serde(default)]
        audio: String,
    }

    /// Updates the media notification when something it shows changed: track, play/pause,
    /// duration, or a jump in position (Android moves the bar by itself while playing).
    pub fn now_playing(app: &AppHandle, np: super::NowPlaying<'_>) {
        let Some(h) = host(app) else { return };
        if np.title.is_empty() {
            return;
        }
        let now = std::time::Instant::now();
        let key = format!("{}\u{1}{}", np.title, np.artist);
        let dur = np.duration.max(0.0).round() as u64;
        {
            let mut shown = h.shown.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((k, playing, d, pos, at)) = shown.as_ref() {
                let expected = if *playing { pos + at.elapsed().as_secs_f64() } else { *pos };
                if *k == key && *playing == np.playing && *d == dur && (np.position - expected).abs() < 3.0 {
                    return;
                }
            }
            *shown = Some((key, np.playing, dur, np.position, now));
        }
        fire(
            app,
            "media",
            json!({
                "title": np.title,
                "artist": np.artist,
                "art": np.art,
                "playing": np.playing,
                "positionMs": (np.position.max(0.0) * 1000.0) as u64,
                "durationMs": dur * 1000,
            }),
        );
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

    pub fn create(app: &AppHandle, spec: Spec<'_>) -> tauri::Result<()> {
        let Some(h) = host(app) else { return Ok(()) };
        {
            let mut created = h.created.lock().unwrap_or_else(|e| e.into_inner());
            if *created {
                return Ok(());
            }
            *created = true;
        }
        *h.url.lock().unwrap_or_else(|e| e.into_inner()) = Some(spec.url.clone());
        fire(app, "create", json!({ "url": spec.url.as_str(), "script": spec.script }));
        // Page loads and in-page navigation: poll the plugin (it cannot call Rust by itself).
        let (app, on_ready, on_media) = (app.clone(), spec.on_ready, spec.on_media);
        std::thread::spawn(move || {
            let mut seen = 0;
            let mut audio = String::new();
            loop {
                // Fast while playing (notification buttons, page loads), slower when paused.
                let playing = host(&app)
                    .and_then(|h| h.shown.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|s| s.1))
                    .unwrap_or(false);
                std::thread::sleep(Duration::from_millis(if playing { 300 } else { 1500 }));
                let Some(st) = call::<PageState>(&app, "state", json!({})) else { continue };
                for a in &st.actions {
                    on_media(&app, a);
                }
                if st.audio != audio {
                    on_media(&app, &format!("audio:{}", st.audio));
                    audio = st.audio.clone();
                }
                let Ok(url) = Url::parse(&st.url) else { continue };
                if let Some(h) = host(&app) {
                    *h.url.lock().unwrap_or_else(|e| e.into_inner()) = Some(url.clone());
                }
                if st.loads != seen {
                    seen = st.loads;
                    on_ready(&app, &url);
                }
            }
        });
        Ok(())
    }

    impl Page {
        pub fn eval(&self, js: String) {
            fire(&self.0, "eval", json!({ "js": js }));
        }

        pub fn eval_with_callback(&self, js: String, done: impl Fn(String) + Send + 'static) {
            #[derive(Deserialize)]
            struct Res {
                result: String,
            }
            enqueue(
                &self.0,
                "eval",
                json!({ "js": js }),
                Some(Box::new(move |res| {
                    if let Some(r) = res.and_then(|v| serde_json::from_value::<Res>(v).ok()) {
                        done(r.result);
                    }
                })),
            );
        }

        pub fn navigate(&self, url: Url) -> Result<(), String> {
            if let Some(h) = host(&self.0) {
                *h.url.lock().unwrap_or_else(|e| e.into_inner()) = Some(url.clone());
            }
            fire(&self.0, "navigate", json!({ "url": url.as_str() }));
            Ok(())
        }

        pub fn url(&self) -> Option<Url> {
            host(&self.0)?.url.lock().unwrap_or_else(|e| e.into_inner()).clone()
        }

        /// Blocks: call off the UI thread (commands are async, loops have their own threads).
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

        /// Sets cookies on the player page: (page URL, Set-Cookie line). Blocks: off the UI thread.
        pub fn set_cookies(&self, cookies: Vec<(String, String)>) -> Result<(), String> {
            let (urls, lines): (Vec<_>, Vec<_>) = cookies.into_iter().unzip();
            request::<Value>(&self.0, "setCookies", json!({ "urls": urls, "lines": lines }))
                .map(|_| ())
                .ok_or_else(|| "cookies not set".to_string())
        }

        pub fn show(&self, visible: bool) -> Result<(), String> {
            fire(&self.0, "show", json!({ "visible": visible }));
            Ok(())
        }

        pub fn clear_data(&self) -> Result<(), String> {
            fire(&self.0, "clear", json!({}));
            Ok(())
        }
    }
}
