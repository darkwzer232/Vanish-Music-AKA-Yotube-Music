// Minimal preload for the hidden YouTube Music playback window.
// All player control & ad-stripping runs via webContents.executeJavaScript() in main process
// to avoid YouTube Music's strict Trusted Types / CSP blocking inline <script> tags.
export {};
