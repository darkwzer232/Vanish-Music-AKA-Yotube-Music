//! Player state machine: what the user wants versus what the YouTube Music page reports.
//! Pure logic (no window, no clock), so it is unit-tested. Ported from electron/ytmEngine.ts.

use serde::Deserialize;

#[derive(Debug, Clone, PartialEq)]
pub struct PendingTrack {
    pub video_id: String,
    pub start_sec: f64,
    pub autoplay: bool,
}

/// One `window.__vanish.poll(...)` result from the page.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Snapshot {
    pub current_time: f64,
    pub duration: f64,
    pub is_playing: bool,
    pub is_buffering: bool,
    pub paused: bool,
    /// Paused by the system (a call, another app's sound), not by a script on the page.
    pub system_pause: bool,
    pub ended: bool,
    pub ad_skipped: bool,
    pub ads_hit: u32,
    pub video_id: String,
    pub has_eq: bool,
    pub live_spectrum: Option<Vec<f64>>,
    pub media_actions: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Telemetry {
    pub current_time: f64,
    pub duration: f64,
    pub is_playing: bool,
    pub is_buffering: bool,
    pub spectrum: Vec<f64>,
}

/// What the caller must do after a snapshot.
#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    /// The page plays although the user paused: pause it again.
    Pause,
    /// The page paused on its own while the user wants music: resume.
    Resume,
    /// The system took the sound away: release the audio output and wait.
    Release,
    /// The Web Audio graph is missing (new <video> element): attach the EQ.
    ApplyEq,
    /// The expected track finished (or YTM autoplayed another one): go to the next track.
    Ended,
    /// A media key or the Windows media overlay: play, pause, next_track, prev_track.
    Media(String),
    /// Ads stripped or skipped since the last tick.
    AdsBlocked(u32),
}

/// What else uses the phone's sound (Android; see YtmHostPlugin.state).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum OtherAudio {
    #[default]
    None,
    Music,
    Call,
}

/// The system paused us. Pressing play again right away would take the sound back from the
/// call or the video, they would take it back from us, and so on.
#[derive(Debug, Clone, Copy)]
struct Interruption {
    since_ms: u64,
    call: bool,
    other: bool,
}

/// Quiet for this long after a call: it is over.
const CALL_OVER_MS: u64 = 2000;
/// Our own sound may still be reported as playing for this long after the pause.
const OWN_TAIL_MS: u64 = 4000;
/// Nobody else made a sound for this long: the pause was not about another app.
const NOBODY_MS: u64 = 8000;
/// Such a guess is made at most this often.
const GUESS_EVERY_MS: u64 = 600_000;

/// Poll ticks (450 ms each) without any progress before the stream is loaded again: about 12 s
/// for a song that was playing, 30 s for one still starting, then 30 s and 60 s between retries.
/// Ticks, not clock time, so waking the computer from sleep does not count as a stall.
const STALL_TICKS: u32 = 27;
const STALL_TICKS_LOADING: u32 = 67;
const STALL_TICKS_MAX: u32 = 133;

/// Load the current track again from where it stopped.
#[derive(Debug, Clone, PartialEq)]
pub struct Reload {
    pub track: PendingTrack,
    /// The page itself may be broken (an offline error page): open it again.
    pub whole_page: bool,
}

pub struct Controller {
    pub volume: u8,
    pub muted: bool,
    pub rate: f64,
    pub playing: bool,
    pub normalize: bool,
    pub pending: Option<PendingTrack>,
    /// Video the page last reported (YouTube Music may have autoplayed another one).
    pub page_video_id: String,
    confirmed: String,
    unexpected_pause_ticks: u32,
    last_toggle_ms: u64,
    last_seek_ms: u64,
    last_seek_target: f64,
    last_ended_key: String,
    last_switch_ms: u64,
    /// Android: the system may pause us (audio focus). Desktop has no such thing.
    pub interruptible: bool,
    interruption: Option<Interruption>,
    other_audio: OtherAudio,
    other_since_ms: u64,
    last_guess_ms: Option<u64>,
    /// Last position of the expected track, and how long it has not moved.
    position: f64,
    progressed: bool,
    stall_ticks: u32,
    stall_retries: u32,
}

impl Default for Controller {
    fn default() -> Self {
        Self {
            volume: 75,
            muted: false,
            rate: 1.0,
            playing: false,
            normalize: true,
            pending: None,
            page_video_id: String::new(),
            confirmed: String::new(),
            unexpected_pause_ticks: 0,
            last_toggle_ms: 0,
            last_seek_ms: 0,
            last_seek_target: 0.0,
            last_ended_key: String::new(),
            last_switch_ms: 0,
            interruptible: cfg!(mobile),
            interruption: None,
            other_audio: OtherAudio::None,
            other_since_ms: 0,
            last_guess_ms: None,
            position: 0.0,
            progressed: false,
            stall_ticks: 0,
            stall_retries: 0,
        }
    }
}

impl Controller {
    pub fn on_play_track(&mut self, video_id: &str, start_sec: f64, autoplay: bool, now: u64) {
        self.interruption = None;
        self.confirmed.clear();
        self.last_ended_key.clear();
        self.unexpected_pause_ticks = 0;
        self.playing = autoplay;
        self.last_switch_ms = now;
        self.pending = Some(PendingTrack { video_id: video_id.to_string(), start_sec, autoplay });
        self.position = start_sec;
        self.progressed = false;
        self.stall_ticks = 0;
        self.stall_retries = 0;
    }

    /// This is still the current track (a late callback must not bring back an older one).
    pub fn expects(&self, video_id: &str) -> bool {
        self.pending.as_ref().is_some_and(|p| p.video_id == video_id)
    }

    /// ... and it should be playing.
    pub fn wants(&self, video_id: &str) -> bool {
        self.playing && self.expects(video_id)
    }

    /// Called on every poll tick, also when the page does not answer. The network dropped and the
    /// page neither plays nor pauses: nothing else would ever start the music again.
    pub fn on_tick(&mut self, now: u64) -> Option<Reload> {
        if !self.playing || self.interruption.is_some() {
            self.stall_ticks = 0;
            return None;
        }
        let pending = self.pending.as_mut()?;
        self.stall_ticks += 1;
        let limit = match self.stall_retries {
            0 if self.progressed => STALL_TICKS,
            0 | 1 => STALL_TICKS_LOADING,
            _ => STALL_TICKS_MAX,
        };
        if self.stall_ticks < limit {
            return None;
        }
        self.stall_ticks = 0;
        self.stall_retries += 1;
        pending.start_sec = self.position;
        pending.autoplay = true;
        self.confirmed.clear();
        self.unexpected_pause_ticks = 0;
        self.last_switch_ms = now;
        Some(Reload { track: pending.clone(), whole_page: self.stall_retries > 1 })
    }

    pub fn on_other_audio(&mut self, other: OtherAudio, now: u64) {
        if other != self.other_audio {
            self.other_audio = other;
            self.other_since_ms = now;
        }
    }

    /// While interrupted: wait. The page starts again by itself when the system gives the sound
    /// back; after a call we also do it, in case it did not. After another app's music or video
    /// the user presses play.
    fn wait_out(&mut self, now: u64) -> Option<Action> {
        let mut i = self.interruption?;
        match self.other_audio {
            OtherAudio::Call => i.call = true,
            // Our own sound counts as "music" until its output has run dry.
            OtherAudio::Music if now.saturating_sub(i.since_ms) >= OWN_TAIL_MS => i.other = true,
            _ => {}
        }
        self.interruption = Some(i);
        if self.other_audio != OtherAudio::None {
            return None;
        }
        let quiet = now.saturating_sub(self.other_since_ms.max(i.since_ms));
        let guess = !i.call
            && !i.other
            && quiet >= NOBODY_MS
            && self.last_guess_ms.is_none_or(|t| now.saturating_sub(t) > GUESS_EVERY_MS);
        if guess {
            self.last_guess_ms = Some(now);
        }
        if guess || (i.call && quiet >= CALL_OVER_MS) {
            self.interruption = None;
            self.last_toggle_ms = now;
            return Some(Action::Resume);
        }
        None
    }

    pub fn on_play(&mut self, now: u64) {
        self.interruption = None;
        self.playing = true;
        self.last_toggle_ms = now;
        self.unexpected_pause_ticks = 0;
        if let Some(p) = self.pending.as_mut() {
            p.autoplay = true;
        }
    }

    pub fn on_pause(&mut self, now: u64) {
        self.interruption = None;
        self.playing = false;
        self.last_toggle_ms = now;
        self.unexpected_pause_ticks = 0;
        if let Some(p) = self.pending.as_mut() {
            p.autoplay = false;
        }
    }

    pub fn on_seek(&mut self, target: f64, now: u64) {
        self.last_seek_ms = now;
        self.last_seek_target = target;
        self.position = target;
        self.stall_ticks = 0;
        // Re-arm end detection: "repeat one" seeks to 0 after the end and must end again.
        self.last_ended_key.clear();
        if let Some(p) = self.pending.as_mut() {
            p.start_sec = target;
        }
    }

    pub fn set_volume(&mut self, volume: f64) -> u8 {
        self.volume = volume.round().clamp(0.0, 100.0) as u8;
        self.muted = self.volume == 0;
        self.volume
    }

    pub fn set_rate(&mut self, rate: f64) -> f64 {
        self.rate = if rate.is_finite() { rate.clamp(0.5, 2.0) } else { 1.0 };
        self.rate
    }

    pub fn on_snapshot(&mut self, snap: &Snapshot, now: u64) -> (Telemetry, Vec<Action>) {
        let mut actions = Vec::new();
        if let Some(list) = &snap.media_actions {
            actions.extend(list.iter().cloned().map(Action::Media));
        }
        if !snap.has_eq && snap.is_playing {
            actions.push(Action::ApplyEq);
        }
        if snap.ad_skipped || snap.ads_hit > 0 {
            actions.push(Action::AdsBlocked(snap.ads_hit.max(1)));
        }

        self.page_video_id = snap.video_id.clone();
        let expected = self.pending.as_ref().map(|p| p.video_id.clone()).unwrap_or_default();
        if !expected.is_empty() && snap.video_id == expected && !snap.ad_skipped {
            self.confirmed = expected.clone();
            let just_seeked = now.saturating_sub(self.last_seek_ms) < 1300;
            // A page that starts over reports 0 first: that is not progress.
            if snap.is_playing && snap.current_time > 0.0 && !just_seeked {
                if (snap.current_time - self.position).abs() > 0.05 {
                    self.stall_ticks = 0;
                    self.stall_retries = 0;
                    self.progressed = true;
                }
                self.position = snap.current_time;
            }
        }
        if snap.ad_skipped {
            self.stall_ticks = 0;
        }

        // The user paused but the page resumed behind our back.
        if !self.playing && !snap.paused && now.saturating_sub(self.last_toggle_ms) > 350 {
            self.last_toggle_ms = now;
            actions.push(Action::Pause);
        }

        // Watchdog: the user wants music, the track has not ended, yet the page paused.
        let switching = now.saturating_sub(self.last_switch_ms) < 2500;
        let settled = !switching && now.saturating_sub(self.last_toggle_ms) >= 1100;
        if !snap.paused || snap.ended {
            self.interruption = None;
        }
        if self.interruption.is_some() {
            actions.extend(self.wait_out(now));
        } else if self.interruptible && self.playing && snap.system_pause && snap.paused && !snap.ended && settled {
            self.interruption = Some(Interruption { since_ms: now, call: false, other: false });
            self.unexpected_pause_ticks = 0;
            actions.push(Action::Release);
        } else if self.playing
            && !snap.ended
            && !snap.ad_skipped
            && snap.paused
            // Just after a switch it is too early to call it an interruption, but a call that
            // took the sound must not be fought either.
            && !(self.interruptible && snap.system_pause)
            && (expected.is_empty() || snap.video_id == expected)
        {
            self.unexpected_pause_ticks += 1;
            if self.unexpected_pause_ticks >= 2 {
                self.unexpected_pause_ticks = 0;
                actions.push(Action::Resume);
            }
        } else if !snap.paused {
            self.unexpected_pause_ticks = 0;
        }

        let just_toggled = now.saturating_sub(self.last_toggle_ms) < 1100;
        let just_seeked = now.saturating_sub(self.last_seek_ms) < 1300;
        let current_time = if just_seeked && (snap.current_time - self.last_seek_target).abs() > 3.0 {
            self.last_seek_target
        } else {
            snap.current_time
        };
        let is_buffering = snap.is_buffering || (self.playing && !snap.ended && snap.paused && switching);
        let is_playing = if self.interruption.is_some() {
            false
        } else if just_toggled {
            self.playing
        } else {
            self.playing && (snap.is_playing || (!snap.ended && snap.paused && self.unexpected_pause_ticks < 3))
        };
        let spectrum = match &snap.live_spectrum {
            Some(bands) => bands.clone(),
            None if is_playing => idle_wave(current_time, now),
            None => vec![0.14, 0.18, 0.15, 0.2, 0.14],
        };

        // Report the end only once the expected track loaded first (never a stale end event).
        let matched = !expected.is_empty() && self.confirmed == expected;
        let ended_expected = matched && snap.ended && snap.video_id == expected;
        let rogue_autoplay = matched
            && self.playing
            && !snap.video_id.is_empty()
            && snap.video_id != expected
            && !snap.ad_skipped
            && now.saturating_sub(self.last_switch_ms) > 2500;
        let key = format!(
            "{}_{}",
            if expected.is_empty() { &snap.video_id } else { &expected },
            self.last_switch_ms
        );
        if (ended_expected || rogue_autoplay) && self.last_ended_key != key {
            self.last_ended_key = key;
            // Hold the page until the UI picks the next track: otherwise YouTube Music's own
            // autoplay keeps playing when the queue is over. The next play_track resumes.
            self.playing = false;
            if let Some(p) = self.pending.as_mut() {
                p.autoplay = false;
            }
            actions.push(Action::Pause);
            actions.push(Action::Ended);
        }

        (
            Telemetry { current_time, duration: snap.duration, is_playing, is_buffering, spectrum },
            actions,
        )
    }
}

/// Spectrum bars while playing without a live analyser (EQ graph not attached yet).
fn idle_wave(time: f64, now: u64) -> Vec<f64> {
    let t = time * 4.4 + now as f64 * 0.0024;
    (0..5)
        .map(|i| {
            let i = i as f64;
            let wave = 0.46 + 0.28 * (t * (1.08 + i * 0.34) + i * 1.35).sin() + 0.18 * (t * (1.8 - i * 0.22) + i * 0.65).cos();
            (wave.clamp(0.16, 0.98) * 1000.0).round() / 1000.0
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snap(video_id: &str) -> Snapshot {
        Snapshot { video_id: video_id.into(), has_eq: true, duration: 200.0, ..Default::default() }
    }

    #[test]
    fn end_fires_once_for_the_expected_track() {
        let mut c = Controller::default();
        c.on_play_track("abc", 0.0, true, 0);
        let playing = Snapshot { is_playing: true, current_time: 10.0, ..snap("abc") };
        assert!(!c.on_snapshot(&playing, 3000).1.contains(&Action::Ended));
        let ended = Snapshot { ended: true, paused: true, current_time: 200.0, ..snap("abc") };
        assert!(c.on_snapshot(&ended, 3500).1.contains(&Action::Ended));
        assert!(!c.on_snapshot(&ended, 4000).1.contains(&Action::Ended));
    }

    fn ticks_to_reload(c: &mut Controller, snap: Option<&Snapshot>, now: u64) -> (u32, Reload) {
        for n in 1..500 {
            if let Some(s) = snap {
                c.on_snapshot(s, now);
            }
            if let Some(r) = c.on_tick(now) {
                return (n, r);
            }
        }
        panic!("never reloaded");
    }

    #[test]
    fn a_stalled_stream_is_loaded_again_where_it_stopped() {
        let mut c = Controller::default();
        c.on_play_track("abc", 0.0, true, 0);
        for i in 1..200u32 {
            let s = Snapshot { is_playing: true, current_time: f64::from(i) * 0.45, ..snap("abc") };
            c.on_snapshot(&s, 5000);
            assert_eq!(c.on_tick(5000), None);
        }
        // Network lost: not paused, not ended, the position stands still.
        let stuck = Snapshot { is_buffering: true, current_time: 89.55, ..snap("abc") };
        let (n, r) = ticks_to_reload(&mut c, Some(&stuck), 9000);
        assert_eq!(n, STALL_TICKS - 1); // the last playing tick already counted one
        assert!((r.track.start_sec - 89.55).abs() < 0.01 && r.track.autoplay && !r.whole_page);
        // Still offline and the page no longer answers: open the page again, less often.
        let (n, r) = ticks_to_reload(&mut c, None, 20000);
        assert_eq!(n, STALL_TICKS_LOADING);
        assert!((r.track.start_sec - 89.55).abs() < 0.01 && r.whole_page);
        assert_eq!(ticks_to_reload(&mut c, None, 50000).0, STALL_TICKS_MAX);
        // Back online: the next stall is handled quickly again.
        let s = Snapshot { is_playing: true, current_time: 90.0, ..snap("abc") };
        c.on_snapshot(&s, 60000);
        assert_eq!(ticks_to_reload(&mut c, None, 60000).0, STALL_TICKS);
    }

    #[test]
    fn a_call_right_after_a_track_change_is_not_fought() {
        let mut c = Controller { interruptible: true, ..Default::default() };
        c.on_play_track("abc", 0.0, true, 0);
        let paused = Snapshot { paused: true, system_pause: true, current_time: 1.0, ..snap("abc") };
        for t in [500, 1000, 1500, 2000, 2400, 3000] {
            assert!(!c.on_snapshot(&paused, t).1.contains(&Action::Resume));
        }
    }

    #[test]
    fn late_callbacks_know_the_track_is_gone() {
        let mut c = Controller::default();
        c.on_play_track("a", 0.0, true, 0);
        assert!(c.wants("a"));
        c.on_play_track("b", 0.0, true, 10);
        assert!(!c.expects("a") && c.wants("b"));
        c.on_pause(20);
        assert!(c.expects("b") && !c.wants("b"));
    }

    #[test]
    fn a_paused_or_finished_track_is_not_a_stall() {
        let mut c = Controller::default();
        c.on_play_track("abc", 0.0, true, 0);
        c.on_pause(100);
        assert!((0..500).all(|_| c.on_tick(9000).is_none()));
        c.on_play(10000);
        c.on_snapshot(&Snapshot { ended: true, paused: true, current_time: 200.0, ..snap("abc") }, 20000);
        assert!((0..500).all(|_| c.on_tick(30000).is_none()));
    }

    #[test]
    fn stale_end_of_previous_track_is_ignored() {
        let mut c = Controller::default();
        c.on_play_track("new", 0.0, true, 0);
        let old_ended = Snapshot { ended: true, paused: true, ..snap("old") };
        let (_, actions) = c.on_snapshot(&old_ended, 500);
        assert!(!actions.contains(&Action::Ended));
    }

    #[test]
    fn seek_rearms_end_for_repeat_one() {
        let mut c = Controller::default();
        c.on_play_track("abc", 0.0, true, 0);
        c.on_snapshot(&Snapshot { is_playing: true, ..snap("abc") }, 3000);
        let ended = Snapshot { ended: true, paused: true, ..snap("abc") };
        assert!(c.on_snapshot(&ended, 3500).1.contains(&Action::Ended));
        c.on_seek(0.0, 3600);
        assert!(c.on_snapshot(&ended, 9000).1.contains(&Action::Ended));
    }

    #[test]
    fn youtube_autoplay_after_the_end_is_paused_and_reported() {
        let mut c = Controller::default();
        c.on_play_track("abc", 0.0, true, 0);
        c.on_snapshot(&Snapshot { is_playing: true, ..snap("abc") }, 3000);
        let rogue = Snapshot { is_playing: true, ..snap("other") };
        let (_, actions) = c.on_snapshot(&rogue, 9000);
        assert!(actions.contains(&Action::Ended));
        assert!(actions.contains(&Action::Pause));
        assert!(!c.playing);
        // Until the UI starts the next track, the stray track is not shown as playing.
        let (t2, _) = c.on_snapshot(&rogue, 9450);
        assert!(!t2.is_playing);
    }

    #[test]
    fn unexpected_pause_resumes_after_two_ticks() {
        let mut c = Controller::default();
        c.on_play_track("abc", 0.0, true, 0);
        let paused = Snapshot { paused: true, ..snap("abc") };
        assert!(!c.on_snapshot(&paused, 5000).1.contains(&Action::Resume));
        assert!(c.on_snapshot(&paused, 5450).1.contains(&Action::Resume));
    }

    /// Plays "abc", then the system pauses it at 10 000 ms.
    fn interrupted() -> (Controller, Snapshot) {
        let mut c = Controller { interruptible: true, ..Default::default() };
        c.on_play_track("abc", 0.0, true, 0);
        c.on_snapshot(&Snapshot { is_playing: true, ..snap("abc") }, 5000);
        let taken = Snapshot { paused: true, system_pause: true, ..snap("abc") };
        let (t, actions) = c.on_snapshot(&taken, 10_000);
        assert_eq!(actions, vec![Action::Release]);
        assert!(!t.is_playing);
        (c, taken)
    }

    fn resumes(c: &mut Controller, s: &Snapshot, from: u64, to: u64) -> bool {
        (from..to).step_by(450).any(|t| c.on_snapshot(s, t).1.contains(&Action::Resume))
    }

    #[test]
    fn a_video_in_another_app_keeps_the_sound() {
        let (mut c, taken) = interrupted();
        c.on_other_audio(OtherAudio::Music, 12_000);
        assert!(!resumes(&mut c, &taken, 12_000, 60_000));
        c.on_other_audio(OtherAudio::None, 60_000);
        assert!(!resumes(&mut c, &taken, 60_000, 200_000));
        c.on_play(200_000);
        assert!(c.on_snapshot(&Snapshot { is_playing: true, ..snap("abc") }, 201_000).0.is_playing);
    }

    #[test]
    fn music_returns_once_after_a_call() {
        let (mut c, taken) = interrupted();
        c.on_other_audio(OtherAudio::Call, 10_500);
        assert!(!resumes(&mut c, &taken, 10_500, 90_000));
        c.on_other_audio(OtherAudio::None, 90_000);
        assert!(!resumes(&mut c, &taken, 90_000, 91_900));
        assert!(resumes(&mut c, &taken, 92_000, 93_000));
    }

    #[test]
    fn our_own_fading_sound_is_not_another_app() {
        let mut c = Controller { interruptible: true, ..Default::default() };
        c.on_other_audio(OtherAudio::Music, 1000);
        c.on_play_track("abc", 0.0, true, 0);
        c.on_snapshot(&Snapshot { is_playing: true, ..snap("abc") }, 5000);
        let taken = Snapshot { paused: true, system_pause: true, ..snap("abc") };
        c.on_snapshot(&taken, 10_000);
        assert!(!resumes(&mut c, &taken, 10_450, 11_500));
        c.on_other_audio(OtherAudio::None, 11_500);
        assert!(resumes(&mut c, &taken, 19_500, 20_500));
    }

    #[test]
    fn the_system_giving_the_sound_back_is_not_fought() {
        let (mut c, _) = interrupted();
        let (t, actions) = c.on_snapshot(&Snapshot { is_playing: true, ..snap("abc") }, 13_000);
        assert!(t.is_playing);
        assert!(actions.is_empty());
    }

    #[test]
    fn a_pause_by_the_user_during_a_call_stays() {
        let (mut c, taken) = interrupted();
        c.on_other_audio(OtherAudio::Call, 10_500);
        c.on_pause(20_000);
        c.on_other_audio(OtherAudio::None, 30_000);
        assert!(!resumes(&mut c, &taken, 30_000, 60_000));
    }

    #[test]
    fn a_system_pause_with_nobody_else_playing_is_retried_only_once() {
        let (mut c, taken) = interrupted();
        assert!(!resumes(&mut c, &taken, 10_450, 17_900));
        assert!(resumes(&mut c, &taken, 18_000, 19_000));
        c.on_snapshot(&Snapshot { is_playing: true, ..snap("abc") }, 20_000);
        assert!(!resumes(&mut c, &taken, 22_000, 120_000));
    }

    #[test]
    fn page_resuming_after_user_pause_is_paused_again() {
        let mut c = Controller::default();
        c.on_play_track("abc", 0.0, true, 0);
        c.on_pause(1000);
        let playing = Snapshot { is_playing: true, ..snap("abc") };
        assert!(!c.on_snapshot(&playing, 1200).1.contains(&Action::Pause));
        assert!(c.on_snapshot(&playing, 1500).1.contains(&Action::Pause));
    }

    #[test]
    fn volume_zero_mutes_and_rate_is_clamped() {
        let mut c = Controller::default();
        assert_eq!(c.set_volume(140.0), 100);
        assert!(!c.muted);
        c.set_volume(0.0);
        assert!(c.muted);
        assert_eq!(c.set_rate(5.0), 2.0);
        assert_eq!(c.set_rate(f64::NAN), 1.0);
    }

    #[test]
    fn time_holds_at_seek_target_while_the_page_catches_up() {
        let mut c = Controller::default();
        c.on_play_track("abc", 0.0, true, 0);
        c.on_seek(120.0, 5000);
        let (t, _) = c.on_snapshot(&Snapshot { is_playing: true, current_time: 4.0, ..snap("abc") }, 5200);
        assert_eq!(t.current_time, 120.0);
    }
}
