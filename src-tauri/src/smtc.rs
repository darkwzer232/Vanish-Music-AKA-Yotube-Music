//! Vanish Sound as a player in Windows' own media controls (volume flyout, lock screen, media
//! keys, and other apps that list or control what is playing). The hidden YouTube Music page
//! would register itself there as "msedgewebview2.exe" with half of the buttons off, so its own
//! session is switched off (BROWSER_ARGS in ytm/mod.rs).

use crate::ytm::host::NowPlaying;
use souvlaki::{MediaControlEvent as Event, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// The last state sent to Windows.
struct Shown {
    track: String,
    playing: bool,
    duration: u64,
    position: f64,
    at: Instant,
}

pub struct Smtc(Mutex<(MediaControls, Option<Shown>)>);

/// Other apps and Windows show the name and icon of the Start menu shortcut with this id
/// (a dev build has none, and does not call this).
#[cfg_attr(debug_assertions, allow(dead_code))]
pub fn set_app_id(id: &str) {
    let wide: Vec<u16> = id.encode_utf16().chain([0]).collect();
    unsafe { windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(wide.as_ptr()) };
}

pub fn setup(app: &AppHandle) -> Result<(), String> {
    let hwnd = app.get_webview_window("main").ok_or("no main window")?.hwnd().map_err(|e| e.to_string())?;
    let mut controls = MediaControls::new(PlatformConfig { display_name: "Vanish Sound", dbus_name: "vanish_sound", hwnd: Some(hwnd.0) })
        .map_err(|e| e.to_string())?;
    let handle = app.clone();
    controls
        .attach(move |e| {
            if let Some(action) = action(&e) {
                crate::ytm::on_media(&handle, &action);
            }
        })
        .map_err(|e| e.to_string())?;
    app.manage(Smtc(Mutex::new((controls, None))));
    Ok(())
}

/// The same action names as the Android notification's buttons.
fn action(e: &Event) -> Option<String> {
    Some(match e {
        Event::Play => "play".into(),
        Event::Pause | Event::Stop => "pause".into(),
        Event::Next => "next_track".into(),
        Event::Previous => "prev_track".into(),
        Event::SetPosition(p) => format!("seek:{}", p.0.as_secs_f64()),
        _ => return None,
    })
}

/// A new track, play/pause, a duration, a jump, or 5 s of playing (Windows does not move the
/// position by itself).
fn changed(s: &Shown, track: &str, np: &NowPlaying<'_>) -> bool {
    let age = s.at.elapsed().as_secs_f64();
    let expected = if s.playing { s.position + age } else { s.position };
    s.track != track
        || s.playing != np.playing
        || s.duration != np.duration.max(0.0).round() as u64
        || (np.position - expected).abs() > 2.0
        || (np.playing && age > 5.0)
}

pub fn update(app: &AppHandle, np: NowPlaying<'_>) {
    let Some(smtc) = app.try_state::<Smtc>() else { return };
    if np.title.is_empty() {
        return;
    }
    let track = format!("{}\u{1}{}\u{1}{}", np.title, np.artist, np.art);
    let mut guard = smtc.0.lock().unwrap_or_else(|e| e.into_inner());
    let (controls, shown) = &mut *guard;
    if shown.as_ref().is_some_and(|s| !changed(s, &track, &np)) {
        return;
    }
    let duration = np.duration.max(0.0).round();
    let mut ok = true;
    if shown.as_ref().is_none_or(|s| s.track != track || s.duration != duration as u64) {
        ok = controls.set_metadata(MediaMetadata {
            title: Some(np.title),
            artist: Some(np.artist),
            album: None,
            cover_url: Some(np.art).filter(|u| u.starts_with("https://")),
            duration: Some(Duration::from_secs_f64(duration)),
        }).is_ok();
    }
    let progress = Some(MediaPosition(Duration::from_secs_f64(np.position.max(0.0))));
    ok &= controls.set_playback(if np.playing { MediaPlayback::Playing { progress } } else { MediaPlayback::Paused { progress } }).is_ok();
    // Windows refused: send everything again next time.
    *shown = ok.then(|| Shown { track, playing: np.playing, duration: duration as u64, position: np.position, at: Instant::now() });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buttons() {
        assert_eq!(action(&Event::Next).as_deref(), Some("next_track"));
        assert_eq!(action(&Event::Stop).as_deref(), Some("pause"));
        assert_eq!(action(&Event::SetPosition(MediaPosition(Duration::from_millis(1500)))).as_deref(), Some("seek:1.5"));
        assert_eq!(action(&Event::Raise), None);
    }

    #[test]
    fn tells_windows_only_about_changes() {
        let np = |playing, position| NowPlaying { title: "t", artist: "a", art: "", playing, position, duration: 100.0 };
        let s = Shown { track: "x".into(), playing: true, duration: 100, position: 10.0, at: Instant::now() };
        assert!(!changed(&s, "x", &np(true, 10.4)));
        assert!(changed(&s, "y", &np(true, 10.4)));
        assert!(changed(&s, "x", &np(false, 10.4)));
        assert!(changed(&s, "x", &np(true, 60.0)));
    }
}
