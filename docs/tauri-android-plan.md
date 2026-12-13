# Vanish Sound on Tauri 2: Windows + Android with sync

Goal: listen on the PC, leave, and continue on the phone from the same second.
Platforms: Windows and Android. iOS, iPadOS and macOS are out of scope.

## Decisions

| Topic | Decision | Why |
|---|---|---|
| App shell | Tauri 2 (Rust core, system WebView) | One code base for Windows and Android; the React UI is reused as is |
| Sound source | YouTube Music's own web player in a WebView, as in the Electron app | YouTube serves full streams only with a PO token, i.e. after passing its bot protection. We do not bypass that. Its own player is allowed to play. |
| Sync | Supabase (Google sign-in, Postgres) | Free tier is enough; polling every minute, position every 20 s |
| Distribution | GitHub Releases: Windows installer + Android APK | Same release workflow as today |

The Electron app stays the shipped version until the Tauri app reaches feature parity.

## Architecture

```
src/                      React UI (shared by Electron, Tauri desktop, Tauri Android)
  lib/bridge.ts           picks the backend: Electron preload, Tauri, or browser preview mock
  lib/tauriBridge.ts      the same API on top of Tauri commands and events
src-tauri/                Rust core + Tauri app
  src/lib.rs              app setup, commands, events
  src/ytm/                YouTube Music: innertube search/browse (HTTP from Rust),
                          player WebView control (script injection + telemetry)
  src/library.rs          favorites, playlists, history (JSON on disk)
  src/sync/               Supabase client: auth, three-way merge, playback hand-off
  src/import/             Spotify / Yandex / SoundCloud import (port of electron/import*)
  gen/android/            Android project (tauri android init)
    PlayerService.kt      foreground service that owns the YouTube Music WebView,
                          MediaSession (lock screen, headset, notification buttons)
```

### Playback engine per platform

- **Windows**: a hidden Tauri WebviewWindow loads music.youtube.com (own data directory, signed in
  once with Google through the system browser, as today). The engine script (port of
  `electron/ytmEngine.ts`: poll, EQ graph, loudness normalisation, media-session hooks) is injected
  with `eval`, and reports state back through a Tauri command allowed only for that origin.
- **Android**: Tauri on mobile has one WebView per activity, and an activity's WebView is paused in the
  background. So the YouTube Music WebView lives in a Kotlin **foreground service**
  (`mediaPlayback` type), which keeps it running with the screen off. The same engine script runs in it.
  The service bridges commands/state to the Rust core through a Tauri mobile plugin.
  A MediaSession exposes play/pause/next/previous to the lock screen, notification and headset.

### Sync model (Supabase)

Done: `src-tauri/src/sync` and `supabase/schema.sql`; setup steps in [sync-setup.md](sync-setup.md).
Sign-in is Google through Supabase Auth (PKCE in the system browser, redirect to 127.0.0.1:43822).

One table, `sync_documents(user_id, kind, data jsonb, device, version, updated_at)`, with RLS so
each user sees only their own rows. Kinds: `library` (without `lastSession`), `settings` (without
this device's own keys) and `session` (what is playing).

Flow:
1. Pull every minute and 3 s after the UI saves; library and settings merge three-way against the
   last version both sides agreed on (`sync/merge.rs`). Writes name that version, so concurrent
   writes from two devices are retried, never lost.
2. The playing device writes `session` every 20 s and on pause / track change. At start the app
   continues another device's session; while open it offers "Continue here" in the sync settings.
   Polling instead of Realtime: simpler, and a minute is enough for library changes.
## Phases

1. **Foundation (Windows)**: Tauri app runs the existing UI; bridge abstraction; Rust commands for
   settings/library; hidden YouTube Music WebView engine with play/pause/seek/volume/telemetry.
   Done: `src-tauri/src/ytm` (agent.js runs in the page, control.rs is the tested state machine,
   mod.rs owns the window and the commands). The page has no command access: Rust reads it with
   `eval_with_callback`, and app commands need a permission granted only to the app's own windows (main, island).
   Google sign-in opens in the player window itself; untested with a real account yet.
   Debug builds: `VANISH_YTM_CDP_PORT=9333` exposes the player page over DevTools protocol.
2. **Feature parity (Windows)**: search/home/collections via innertube from Rust (done:
   `src-tauri/src/innertube`, tested on captured responses and checked against the Electron parser), lyrics (done: `src-tauri/src/lyrics.rs`), EQ,
   Dynamic Island (done: `src-tauri/src/island.rs`), hotkeys and tray (done: `src-tauri/src/desktop.rs`;
   media keys come through the player page's media session), import (done for files, text, Spotify and
   Yandex links and accounts: `src-tauri/src/import`; SoundCloud and Spotify without a Client ID still to
   do), update check (done: `src-tauri/src/updates.rs`), Discord status (done:
   `src-tauri/src/discord.rs`). Replace Electron in releases.
3. **Sync**: done on Windows (see Sync model). Not yet verified against a real project.
4. **Android**: `tauri android init`, foreground PlayerService + MediaSession, mobile layout,
   APK in the release workflow.

## Needs from the user

- Phase 3: a Supabase project with Google sign-in set up (docs/sync-setup.md); URL + publishable key.
- Phase 4: an Android phone with "install unknown apps" allowed, for testing the APK.
- Phase 4 build tooling: Android SDK + NDK + JDK 17 (installed by the release workflow in CI; locally optional).
