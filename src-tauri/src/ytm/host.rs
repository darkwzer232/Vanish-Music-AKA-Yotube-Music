//! Where YouTube Music's player page lives. Windows: a hidden WebView window ("ytm").
//! Android: a hidden WebView behind the app's page, owned by YtmHostPlugin.kt (one window
//! only on phones). The player code in mod.rs talks to the page only through `Page`.

use tauri::{AppHandle, Url};

/// What `create` needs: first URL, profile folder (Windows), browser flags (Windows),
/// the agent script run at document start, and the page-loaded callback.
#[cfg_attr(mobile, allow(dead_code))]
pub struct Spec<'a> {
    pub url: Url,
    pub profile: std::path::PathBuf,
    pub browser_args: &'a str,
    pub script: &'a str,
    pub on_ready: fn(&AppHandle, &Url),
    /// Windows only: the user closed the window (sign-in finished or given up).
    pub on_close: fn(&AppHandle),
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
    use std::sync::Mutex;
    use std::time::Duration;
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Manager, Url, Wry};

    /// Desktop Chrome: the agent script is written for YouTube Music's desktop page.
    const USER_AGENT: &str =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    struct Host {
        handle: PluginHandle<Wry>,
        /// Last URL seen by the watcher: `url()` must not block (it is read with locks held).
        url: Mutex<Option<Url>>,
        created: Mutex<bool>,
    }

    /// Registers YtmHostPlugin.kt. Its commands get no capability, so only Rust can call them.
    pub fn plugin() -> TauriPlugin<Wry> {
        Builder::new("ytmhost")
            .setup(|app, api| {
                let handle = api.register_android_plugin("com.vanishsound.app", "YtmHostPlugin")?;
                app.manage(Host { handle, url: Mutex::new(None), created: Mutex::new(false) });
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

    /// The plugin answers on Android's UI thread, so never wait for it there: every call that
    /// does not need an answer runs on its own thread.
    fn call<T: serde::de::DeserializeOwned>(app: &AppHandle, cmd: &str, payload: Value) -> Option<T> {
        host(app)?.handle.run_mobile_plugin::<T>(cmd, payload).ok()
    }

    fn fire(app: &AppHandle, cmd: &'static str, payload: Value) {
        let app = app.clone();
        std::thread::spawn(move || {
            let _ = call::<Value>(&app, cmd, payload);
        });
    }

    #[derive(Deserialize)]
    struct PageState {
        url: String,
        loads: u64,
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
        fire(app, "create", json!({ "url": spec.url.as_str(), "script": spec.script, "userAgent": USER_AGENT }));
        // Page loads and in-page navigation: poll the plugin (it cannot call Rust by itself).
        let (app, on_ready) = (app.clone(), spec.on_ready);
        std::thread::spawn(move || {
            let mut seen = 0;
            loop {
                std::thread::sleep(Duration::from_millis(300));
                let Some(st) = call::<PageState>(&app, "state", json!({})) else { continue };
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
            let app = self.0.clone();
            std::thread::spawn(move || {
                #[derive(Deserialize)]
                struct Res {
                    result: String,
                }
                if let Some(r) = call::<Res>(&app, "eval", json!({ "js": js })) {
                    done(r.result);
                }
            });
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
            let raw = call::<Res>(&self.0, "cookies", json!({ "url": url.as_str() })).map(|r| r.cookies).unwrap_or_default();
            raw.split(';')
                .filter_map(|kv| kv.trim().split_once('='))
                .map(|(k, v)| (k.to_owned(), v.to_owned()))
                .collect()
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
