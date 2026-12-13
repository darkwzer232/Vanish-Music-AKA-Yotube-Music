# Vanish Sound on Tauri 2: Windows + Android with sync

Goal: listen on the PC, leave, and continue on the phone from the same second.
Platforms: Windows and Android. iOS, iPadOS and macOS are out of scope.

## Decisions

| Topic | Decision | Why |
|---|---|---|
| App shell | Tauri 2 (Rust core, system WebView) | One code base for Windows and Android; the React UI is reused as is |
| Sound source | YouTube Music's own web player in a WebView, as in the Electron app | YouTube serves full streams only with a PO token, i.e. after passing its bot protection. We do not bypass that. Its own player is allowed to play. |
| Sync | Supabase (email sign-in, Postgres, Realtime) | Free tier is enough; Realtime pushes "now playing" to other devices instantly |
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
  src/sync.rs             Supabase client: auth, library sync, playback hand-off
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

Tables (row-level security: each user sees only their own rows):

- `devices(id, user_id, name, platform, last_seen)`
- `playback_state(user_id PK, device_id, track jsonb, position_sec, is_playing, queue jsonb, queue_index, updated_at)`
- `library_items(user_id, kind 'favorite'|'playlist'|'history', id, data jsonb, updated_at, deleted)`

Flow:
1. The playing device writes `playback_state` every ~10 s and on every pause / seek / track change.
2. Other devices subscribe to it via Realtime. When the app opens and another device was playing in
   the last hours, it offers "Continue from 2:31 — <track>" and starts the same queue at that second.
3. Library changes are last-write-wins per item (`updated_at`), with soft deletes.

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
3. **Sync**: Supabase project, sign-in screen, library sync, playback hand-off.
4. **Android**: `tauri android init`, foreground PlayerService + MediaSession, mobile layout,
   APK in the release workflow.

## Needs from the user

- Phase 3: a Supabase project (URL + anon key; the anon key is public by design, RLS protects data).
- Phase 4: an Android phone with "install unknown apps" allowed, for testing the APK.
- Phase 4 build tooling: Android SDK + NDK + JDK 17 (installed by the release workflow in CI; locally optional).
