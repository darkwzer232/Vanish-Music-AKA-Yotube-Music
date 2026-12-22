import React, { useEffect, useRef, useState } from "react";
import {
  Palette,
  Sparkles,
  Gamepad2,
  Keyboard,
  Cpu,
  Check,
  Download,
  RefreshCw,
  UserCheck,
  LogIn,
  LogOut,
  KeyRound,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../../i18n/translations";
import { api } from "../../lib/bridge";
import { SyncSettings } from "./SyncSettings";
import { isMobile } from "../../lib/platform";
import { isTauri } from "../../lib/tauriVanish";
import { LoginHandoff } from "./LoginHandoff";
import type { AppSettings } from "../../types/music";
import { THEMES, withThemeReveal } from "../../lib/themes";
import { CustomStyleEditor } from "./CustomStyleEditor";


const ACCENTS = ["#ff8a4c", "#38bdf8", "#4ade94", "#fb7185", "#fbbf24", "#e8e2d9"];

// Module scope: declared inside render it was a new component type on every render, so React
// remounted every switch (lost focus, restarted the CSS transition).
const Switch = ({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) => (
  <button
    type="button"
    className={`switch ${value ? "on" : ""}`}
    onClick={() => onChange(!value)}
  >
    <span className="switch-knob" />
  </button>
);

export const SettingsView: React.FC = () => {
  const updateProgress = useAppStore((s) => s.updateProgress);
  const {
    settings,
    playback,
    updateInfo,
    saveSettings,
    checkUpdates,
    setAuthModalOpen,
    logoutGoogle,
    importGoogleCookies,
  } = useAppStore(
    useShallow((s) => ({
      settings: s.settings,
      playback: s.playback,
      updateInfo: s.updateInfo,
      saveSettings: s.saveSettings,
      checkUpdates: s.checkUpdates,
      setAuthModalOpen: s.setAuthModalOpen,
      logoutGoogle: s.logoutGoogle,
      importGoogleCookies: s.importGoogleCookies,
    }))
  );
  const t = useT(settings.language);
  const isEn = settings.language === "en";
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [showCookieBox, setShowCookieBox] = useState(false);
  const [cookieText, setCookieText] = useState("");
  const [discordStatus, setDiscordStatus] = useState<{
    connected: boolean;
    username: string | null;
    error: string | null;
  }>({ connected: false, username: null, error: null });

  // The settings the draft was last taken from. While the draft is untouched it follows every
  // change (EQ, speed, island toggles, other devices); once edited, the edits are kept until
  // "Apply" instead of being thrown away by the next unrelated settings update.
  const baseRef = useRef(settings);
  useEffect(() => {
    setDraft((cur) => (cur === baseRef.current ? settings : cur));
    baseRef.current = settings;
  }, [settings]);

  useEffect(() => {
    if (isMobile) return;
    void api.getDiscordStatus().then(setDiscordStatus);
    return api.listenEvent<{ connected: boolean; username: string | null; error: string | null }>(
      "discord-status",
      setDiscordStatus
    );
  }, []);

  // Looks apply at once (no Save needed); a theme switch opens as a circle from the click.
  const applyNow = (next: AppSettings, e?: React.MouseEvent) => {
    baseRef.current = next;
    setDraft(next);
    if (e && next.theme !== draft.theme) withThemeReveal(e.clientX, e.clientY, () => saveSettings(next));
    else void saveSettings(next);
  };

  const apply = () => {
    // Saved: the draft is clean again and takes the saved settings when they arrive.
    baseRef.current = draft;
    void saveSettings(draft);
  };

  return (
    <div className="settings-wrap">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div>
          <h1 className="greeting-title" style={{ fontSize: 24 }}>
            {t.settingsTitle}
          </h1>
          <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 2 }}>
            {t.settingsSubtitle}
          </div>
        </div>
        <button className="btn-primary" onClick={apply}>
          <Check size={14} /> {t.applyBtn}
        </button>
      </div>

      {/* Google Account Section: Google blocks sign-in inside apps on phones. */}
      {isMobile ? (
      <section className="settings-group">
        <div className="settings-group-title">
          <UserCheck size={16} style={{ color: "var(--accent)" }} />
          {isEn ? "Google Account" : "Аккаунт Google"}
        </div>
        {playback.loggedIn && (
          <div className="setting-label" style={{ marginBottom: 6 }}>
            {playback.accountName || t.connectedGoogle}
          </div>
        )}
        <LoginHandoff isEn={isEn} loggedIn={playback.loggedIn} />
      </section>
      ) : (
      <section className="settings-group">
        <div className="settings-group-title">
          <UserCheck size={16} style={{ color: "var(--accent)" }} />
          {isEn ? "Google Account (Chromium)" : "Аккаунт Google (Chromium)"}
        </div>

        <div className="setting-row">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {playback.accountAvatar && (
              <img
                src={playback.accountAvatar}
                alt=""
                style={{ width: 38, height: 38, borderRadius: "50%", objectFit: "cover" }}
              />
            )}
            <div className="setting-text">
              <span className="setting-label">
                {playback.loggedIn
                  ? playback.accountName || t.connectedGoogle
                  : isEn
                    ? "Not signed in"
                    : "Вход не выполнен"}
              </span>
              <span className="setting-desc">
                {isEn
                  ? "Signs in via native Chromium session with Google-safe auth headers."
                  : "Вход через встроенный Chromium с безопасными заголовками для accounts.google.com."}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn-primary" onClick={() => setAuthModalOpen(true)}>
              <LogIn size={14} />
              {playback.loggedIn
                ? isEn
                  ? "Switch / Reconnect"
                  : "Сменить / Войти заново"
                : t.signInGoogle}
            </button>
            {playback.loggedIn && (
              <button className="btn-ghost" onClick={() => void logoutGoogle()}>
                <LogOut size={14} /> {isEn ? "Sign out" : "Выйти"}
              </button>
            )}
          </div>
        </div>

        {/* Not ported to the Tauri app (importGoogleCookies there always fails). */}
        {!isTauri() && (
        <div>
          <button
            className="chrome-pill"
            onClick={() => setShowCookieBox((v) => !v)}
            style={{ fontSize: 11.5 }}
          >
            <KeyRound size={12} />
            {isEn
              ? "Sign in via Chrome/Edge cookies (if Google blocks embedded login)"
              : "Вход через Chrome / Edge (если Google заблокировал окно входа)"}
          </button>

          {showCookieBox && (
            <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5 }}>
                {isEn
                  ? "1. Open music.youtube.com in Chrome/Edge while signed in. 2. Press F12 → Network → right-click any request → Copy as cURL (or copy Cookie header) and paste here:"
                  : "1. Войдите на music.youtube.com в обычном Chrome/Edge. 2. Нажмите F12 → Сеть (Network) → ПКМ по любому запросу → Копировать как cURL (или скопируйте заголовок Cookie) и вставьте ниже:"}
              </div>
              <textarea
                className="field-input"
                style={{ height: 82, padding: 10, resize: "vertical" }}
                placeholder="curl 'https://music.youtube.com/...' -H 'cookie: ...'  или  SAPISID=...; __Secure-3PAPISID=..."
                value={cookieText}
                onChange={(e) => setCookieText(e.target.value)}
              />
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  className="btn-primary"
                  onClick={async () => {
                    const ok = await importGoogleCookies(cookieText);
                    if (ok) {
                      setCookieText("");
                      setShowCookieBox(false);
                    }
                  }}
                >
                  {isEn ? "Apply Session" : "Подключить аккаунт"}
                </button>
                <button
                  className="btn-ghost"
                  onClick={() => void api.openExternal("https://music.youtube.com")}
                >
                  {isEn ? "Open YouTube Music in Browser" : "Открыть YouTube Music в браузере"}
                </button>
              </div>
            </div>
          )}
        </div>
        )}
        <LoginHandoff isEn={isEn} loggedIn={playback.loggedIn} />
      </section>
      )}

      {/* Appearance */}
      <section className="settings-group">
        <div className="settings-group-title">
          <Palette size={16} style={{ color: "var(--accent)" }} />
          {t.secAppearance}
        </div>

        <div className="theme-grid">
          {THEMES.map((th) => (
            <button
              key={th.id}
              className={`theme-card ${draft.theme === th.id ? "active" : ""}`}
              onClick={(e) => applyNow({ ...draft, theme: th.id }, e)}
            >
              <div className="theme-swatch-bar" style={{ background: th.preview }} />
              <span style={{ fontSize: 12.5, fontWeight: 700 }}>{th.name}</span>
            </button>
          ))}
          <button
            className={`theme-card ${draft.theme === "custom" ? "active" : ""}`}
            onClick={(e) => applyNow({ ...draft, theme: "custom" }, e)}
          >
            <div className="theme-swatch-bar theme-swatch-custom" />
            <span style={{ fontSize: 12.5, fontWeight: 700 }}>{isEn ? "My style" : "Свой стиль"}</span>
          </button>
        </div>
        {draft.theme === "custom" && (
          <CustomStyleEditor value={draft.customTheme} isEn={isEn} onChange={(customTheme) => applyNow({ ...draft, customTheme })} />
        )}

        <div className="setting-row">
          <span className="setting-label">{t.fontLabel}</span>
          <select
            className="field-select"
            value={["JetBrains Mono", "Roboto Flex", "system"].includes(draft.fontFamily) ? draft.fontFamily : "Golos Text"}
            onChange={(e) => setDraft({ ...draft, fontFamily: e.target.value })}
          >
            <option value="Golos Text">Golos Text</option>
            <option value="JetBrains Mono">JetBrains Mono</option>
            <option value="Roboto Flex">Roboto Flex</option>
            <option value="system">{isEn ? "System" : "Системный"}</option>
          </select>
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.accentModeLabel}</span>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <select
              className="field-select"
              value={draft.accentMode}
              onChange={(e) => setDraft({ ...draft, accentMode: e.target.value })}
            >
              <option value="dynamic">{t.accentDynamic}</option>
              <option value="custom">{t.accentCustom}</option>
            </select>
            {draft.accentMode === "custom" && (
              <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                {ACCENTS.map((c) => (
                  <button
                    key={c}
                    onClick={() => setDraft({ ...draft, accentColor: c })}
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: "50%",
                      background: c,
                      border:
                        draft.accentColor === c ? "2px solid #fff" : "1px solid transparent",
                    }}
                  />
                ))}
                <input
                  type="color"
                  value={draft.accentColor}
                  onChange={(e) => setDraft({ ...draft, accentColor: e.target.value })}
                  style={{ width: 26, height: 26, border: "none", background: "none" }}
                />
              </div>
            )}
          </div>
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.languageLabel}</span>
          <select
            className="field-select"
            value={draft.language}
            onChange={(e) => setDraft({ ...draft, language: e.target.value })}
          >
            <option value="ru">Русский</option>
            <option value="en">English</option>
          </select>
        </div>
      </section>

      {/* Dynamic Island, Discord: Windows only */}
      {!isMobile && (<>
      <section className="settings-group">
        <div className="settings-group-title">
          <Sparkles size={16} style={{ color: "var(--accent)" }} />
          {t.secDynamicIsland}
        </div>

        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">{t.islandEnableLabel}</span>
            <span className="setting-desc">{t.islandEnableDesc}</span>
          </div>
          <Switch
            value={draft.island.enabled}
            onChange={(enabled) => setDraft({ ...draft, island: { ...draft.island, enabled } })}
          />
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.islandPosLabel}</span>
          <select
            className="field-select"
            value={draft.island.position}
            onChange={(e) =>
              setDraft({ ...draft, island: { ...draft.island, position: e.target.value } })
            }
          >
            <option value="top-center">Top Center</option>
            <option value="top-left">Top Left</option>
            <option value="top-right">Top Right</option>
            <option value="bottom-center">Bottom Center</option>
          </select>
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.islandLyricsLabel}</span>
          <Switch
            value={draft.island.showLyrics}
            onChange={(showLyrics) =>
              setDraft({ ...draft, island: { ...draft.island, showLyrics } })
            }
          />
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.islandVizLabel}</span>
          <Switch
            value={draft.island.showVisualizer}
            onChange={(showVisualizer) =>
              setDraft({ ...draft, island: { ...draft.island, showVisualizer } })
            }
          />
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.islandAutoExpandLabel}</span>
          <Switch
            value={draft.island.autoExpandOnTrackChange}
            onChange={(autoExpandOnTrackChange) =>
              setDraft({ ...draft, island: { ...draft.island, autoExpandOnTrackChange } })
            }
          />
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.islandPinLabel}</span>
          <Switch
            value={draft.island.pinned}
            onChange={(pinned) => setDraft({ ...draft, island: { ...draft.island, pinned } })}
          />
        </div>
      </section>

      {/* Discord RPC */}
      <section className="settings-group">
        <div className="settings-group-title" style={{ justifyContent: "space-between", width: "100%" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Gamepad2 size={16} style={{ color: "var(--accent)" }} />
            {t.secDiscord}
          </span>
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              color: discordStatus.connected ? "#4ade80" : "var(--text-muted)",
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
            }}
          >
            <span
              className="status-dot"
              style={{ background: discordStatus.connected ? "#4ade80" : "var(--text-muted)" }}
            />
            {discordStatus.connected
              ? `${isEn ? "Connected" : "Подключено"} (${discordStatus.username || "Discord"})`
              : discordStatus.error || (isEn ? "Disconnected" : "Не подключено")}
          </span>
        </div>
        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">{t.discordEnableLabel}</span>
            <span className="setting-desc">{t.discordEnableDesc}</span>
          </div>
          <Switch
            value={draft.discordRpc}
            onChange={(discordRpc) => setDraft({ ...draft, discordRpc })}
          />
        </div>
        <div className="setting-row">
          <span className="setting-label">{t.discordIdLabel}</span>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              className="field-input"
              style={{ width: 210, fontFamily: "var(--font-mono)", fontSize: 12 }}
              value={draft.discordClientId}
              onChange={(e) => setDraft({ ...draft, discordClientId: e.target.value })}
            />
            <button
              className="btn-ghost"
              style={{ height: 34, fontSize: 12 }}
              onClick={async () => {
                await saveSettings(draft);
                const st = await api.reconnectDiscord();
                setDiscordStatus(st);
              }}
            >
              <RefreshCw size={13} /> {isEn ? "Reconnect" : "Проверить"}
            </button>
          </div>
        </div>
      </section>
      </>)}

      <SyncSettings draft={draft} setDraft={setDraft} saveSettings={saveSettings} isEn={isEn} />

      {/* Global Hotkeys: Windows only */}
      {!isMobile && (
      <section className="settings-group">
        <div className="settings-group-title">
          <Keyboard size={16} style={{ color: "var(--accent)" }} />
          {t.secHotkeys}
        </div>
        {(
          [
            ["playPause", "Play / Pause"],
            ["nextTrack", "Next Track"],
            ["prevTrack", "Previous Track"],
            ["toggleIsland", "Toggle Dynamic Island"],
            ["volumeUp", "Volume Up"],
            ["volumeDown", "Volume Down"],
          ] as [keyof AppSettings["hotkeys"], string][]
        ).map(([key, label]) => (
          <div key={key} className="setting-row">
            <span className="setting-label">{label}</span>
            <input
              className="field-input"
              style={{ width: 210, fontFamily: "var(--font-mono)", fontSize: 12 }}
              value={draft.hotkeys[key]}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  hotkeys: { ...draft.hotkeys, [key]: e.target.value },
                })
              }
            />
          </div>
        ))}
      </section>
      )}

      {/* System */}
      <section className="settings-group" style={{ borderBottom: "none" }}>
        <div className="settings-group-title">
          <Cpu size={16} style={{ color: "var(--accent)" }} />
          {t.secSystem}
        </div>

        {!isMobile && (
        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">{t.trayLabel}</span>
            <span className="setting-desc">{t.trayDesc}</span>
          </div>
          <Switch
            value={draft.minimizeToTray}
            onChange={(minimizeToTray) => setDraft({ ...draft, minimizeToTray })}
          />
        </div>
        )}

        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">{t.memSaverLabel}</span>
            <span className="setting-desc">{t.memSaverDesc}</span>
          </div>
          <Switch
            value={draft.memorySaver}
            onChange={(memorySaver) => setDraft({ ...draft, memorySaver })}
          />
        </div>

        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">{t.normalizeLabel}</span>
            <span className="setting-desc">{t.normalizeDesc}</span>
          </div>
          <Switch
            value={draft.normalizeVolume}
            onChange={(normalizeVolume) => setDraft({ ...draft, normalizeVolume })}
          />
        </div>

        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">{t.uncensoredLabel}</span>
            <span className="setting-desc">{t.uncensoredDesc}</span>
          </div>
          <Switch
            value={draft.uncensored !== false}
            onChange={(uncensored) => setDraft({ ...draft, uncensored })}
          />
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.autoplayLabel}</span>
          <Switch
            value={draft.autoplayRadio}
            onChange={(autoplayRadio) => setDraft({ ...draft, autoplayRadio })}
          />
        </div>

        {!isMobile && (
        <div className="setting-row">
          <span className="setting-label">{t.updatesRepoLabel}</span>
          <input
            className="field-input"
            style={{ width: 240 }}
            placeholder="username/vanish-sound"
            value={draft.githubRepo}
            onChange={(e) => setDraft({ ...draft, githubRepo: e.target.value })}
          />
        </div>
        )}

        <div className="setting-row">
          <span className="setting-label">
            {updateInfo?.hasUpdate
              ? `${t.updateAvailable}: v${updateInfo.latestVersion}`
              : updateInfo ? `${t.upToDate} (v${updateInfo.currentVersion})` : t.upToDate}
          </span>
          <button className="btn-ghost" onClick={() => void checkUpdates()}>
            <RefreshCw size={14} /> {t.checkUpdatesBtn}
          </button>
          {updateInfo?.hasUpdate && (
            <button className="btn-ghost" disabled={updateProgress !== null} onClick={() => void useAppStore.getState().installUpdate()}>
              <Download size={14} /> {updateProgress === null ? "Обновить" : `${Math.round(updateProgress * 100)}%`}
            </button>
          )}
        </div>
      </section>
    </div>
  );
};
