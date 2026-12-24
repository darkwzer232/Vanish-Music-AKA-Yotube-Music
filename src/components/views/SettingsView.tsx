import React, { useEffect, useState } from "react";
import {
  Palette,
  Sparkles,
  Gamepad2,
  Keyboard,
  Cpu,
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
import { systemReducesMotion } from "../../lib/motion";
import { api } from "../../lib/bridge";
import { SyncSettings } from "./SyncSettings";
import { isMobile } from "../../lib/platform";
import { isTauri } from "../../lib/tauriVanish";
import { LoginHandoff } from "./LoginHandoff";
import type { AppSettings } from "../../types/music";
import { THEMES, withThemeReveal, fontFace } from "../../lib/themes";
import { CustomStyleEditor } from "./CustomStyleEditor";
import { TextField } from "../TextField";


const ACCENTS = ["#ff8a4c", "#38bdf8", "#4ade94", "#fb7185", "#fbbf24", "#e8e2d9"];

// Module scope: declared inside render it was a new component type on every render, so React
// remounted every switch (lost focus, restarted the CSS transition).
const Switch = ({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) => (
  <button
    type="button"
    role="switch"
    aria-checked={value}
    aria-label={label}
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
    changeSettings,
    settingsSaved,
    checkUpdates,
    setAuthModalOpen,
    logoutGoogle,
    importGoogleCookies,
  } = useAppStore(
    useShallow((s) => ({
      settings: s.settings,
      playback: s.playback,
      updateInfo: s.updateInfo,
      changeSettings: s.changeSettings,
      settingsSaved: s.settingsSaved,
      checkUpdates: s.checkUpdates,
      setAuthModalOpen: s.setAuthModalOpen,
      logoutGoogle: s.logoutGoogle,
      importGoogleCookies: s.importGoogleCookies,
    }))
  );
  const t = useT(settings.language);
  const isEn = settings.language === "en";
  const [showCookieBox, setShowCookieBox] = useState(false);
  const [cookieText, setCookieText] = useState("");
  const [discordStatus, setDiscordStatus] = useState<{
    connected: boolean;
    username: string | null;
    error: string | null;
  }>({ connected: false, username: null, error: null });

  useEffect(() => {
    if (isMobile) return;
    void api.getDiscordStatus().then(setDiscordStatus);
    return api.listenEvent<{ connected: boolean; username: string | null; error: string | null }>(
      "discord-status",
      setDiscordStatus
    );
  }, []);

  // Every choice applies at once. A theme opens as a circle from the click.
  const change = (patch: Partial<AppSettings>, e?: React.MouseEvent) => {
    const save = () => void changeSettings((s) => ({ ...s, ...patch }));
    if (e && patch.theme !== settings.theme) withThemeReveal(e.clientX, e.clientY, save);
    else save();
  };
  const changeIsland = (patch: Partial<AppSettings["island"]>) =>
    void changeSettings((s) => ({ ...s, island: { ...s.island, ...patch } }));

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
              className={`theme-card ${settings.theme === th.id ? "active" : ""}`}
              onClick={(e) => change({ theme: th.id }, e)}
            >
              <div className="theme-swatch-bar" style={{ background: th.preview }} />
              <span style={{ fontSize: 12.5, fontWeight: 700 }}>{th.name}</span>
            </button>
          ))}
          <button
            className={`theme-card ${settings.theme === "custom" ? "active" : ""}`}
            onClick={(e) => change({ theme: "custom" }, e)}
          >
            <div className="theme-swatch-bar theme-swatch-custom" />
            <span style={{ fontSize: 12.5, fontWeight: 700 }}>{isEn ? "My style" : "Свой стиль"}</span>
          </button>
        </div>
        {settings.theme === "custom" && (
          <CustomStyleEditor value={settings.customTheme} isEn={isEn} onChange={(customTheme) => change({ customTheme })} />
        )}

        <div className="setting-row">
          <span className="setting-label">{t.fontLabel}</span>
          <select
            className="field-select"
            aria-label={t.fontLabel}
            value={fontFace(settings.fontFamily) ? settings.fontFamily : "theme"}
            onChange={(e) => change({ fontFamily: e.target.value })}
          >
            <option value="theme">{isEn ? "As in the theme" : "Как в теме"}</option>
            <option value="Golos">Golos Text</option>
            <option value="JetBrains Mono">JetBrains Mono</option>
            <option value="Roboto Flex">Roboto Flex</option>
            <option value="system">{isEn ? "System" : "Системный"}</option>
          </select>
        </div>

        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">{t.motionLabel}</span>
            <span className="setting-desc">
              {settings.motion === "system" && systemReducesMotion() ? t.motionAutoOff : t.motionDesc}
            </span>
          </div>
          <select
            className="field-select"
            aria-label={t.motionLabel}
            value={["calm", "off", "system"].includes(settings.motion ?? "") ? settings.motion : "full"}
            onChange={(e) => change({ motion: e.target.value })}
          >
            <option value="full">{t.motionFull}</option>
            <option value="calm">{t.motionCalm}</option>
            <option value="off">{t.motionOff}</option>
            <option value="system">{t.motionAuto}</option>
          </select>
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.accentModeLabel}</span>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <select
              className="field-select"
              value={settings.accentMode}
              onChange={(e) => change({ accentMode: e.target.value })}
            >
              <option value="dynamic">{t.accentDynamic}</option>
              <option value="custom">{t.accentCustom}</option>
            </select>
            {settings.accentMode === "custom" && (
              <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                {ACCENTS.map((c) => (
                  <button
                    key={c}
                    aria-label={c}
                    aria-pressed={settings.accentColor === c}
                    onClick={() => change({ accentColor: c })}
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: "50%",
                      background: c,
                      border:
                        settings.accentColor === c ? "2px solid #fff" : "1px solid transparent",
                    }}
                  />
                ))}
                <input
                  type="color"
                  value={settings.accentColor}
                  onChange={(e) => change({ accentColor: e.target.value })}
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
            value={settings.language}
            onChange={(e) => change({ language: e.target.value })}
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
            label={t.islandEnableLabel}
            value={settings.island.enabled}
            onChange={(enabled) => changeIsland({ enabled })}
          />
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.islandPosLabel}</span>
          <select
            className="field-select"
            value={settings.island.position}
            onChange={(e) =>
              changeIsland({ position: e.target.value })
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
            label={t.islandLyricsLabel}
            value={settings.island.showLyrics}
            onChange={(showLyrics) =>
              changeIsland({ showLyrics })
            }
          />
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.islandVizLabel}</span>
          <Switch
            label={t.islandVizLabel}
            value={settings.island.showVisualizer}
            onChange={(showVisualizer) =>
              changeIsland({ showVisualizer })
            }
          />
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.islandAutoExpandLabel}</span>
          <Switch
            label={t.islandAutoExpandLabel}
            value={settings.island.autoExpandOnTrackChange}
            onChange={(autoExpandOnTrackChange) =>
              changeIsland({ autoExpandOnTrackChange })
            }
          />
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.islandPinLabel}</span>
          <Switch
            label={t.islandPinLabel}
            value={settings.island.pinned}
            onChange={(pinned) => changeIsland({ pinned })}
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
            label={t.discordEnableLabel}
            value={settings.discordRpc}
            onChange={(discordRpc) => change({ discordRpc })}
          />
        </div>
        <div className="setting-row">
          <span className="setting-label">{t.discordIdLabel}</span>
          <div style={{ display: "flex", gap: 8 }}>
            <TextField
              aria-label={t.discordIdLabel}
              style={{ width: 210, fontFamily: "var(--font-mono)", fontSize: 12 }}
              value={settings.discordClientId}
              onCommit={(discordClientId) => change({ discordClientId })}
            />
            <button
              className="btn-ghost"
              style={{ height: 34, fontSize: 12 }}
              onClick={async () => {
                if (!(await settingsSaved())) return;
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

      <SyncSettings settings={settings} change={change} settingsSaved={settingsSaved} isEn={isEn} />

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
            <TextField
              aria-label={label}
              style={{ width: 210, fontFamily: "var(--font-mono)", fontSize: 12 }}
              value={settings.hotkeys[key]}
              onCommit={(keys) => void changeSettings((s) => ({ ...s, hotkeys: { ...s.hotkeys, [key]: keys } }))}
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
            label={t.trayLabel}
            value={settings.minimizeToTray}
            onChange={(minimizeToTray) => change({ minimizeToTray })}
          />
        </div>
        )}

        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">{t.memSaverLabel}</span>
            <span className="setting-desc">{t.memSaverDesc}</span>
          </div>
          <Switch
            label={t.memSaverLabel}
            value={settings.memorySaver}
            onChange={(memorySaver) => change({ memorySaver })}
          />
        </div>

        {!isMobile && (
          <div className="setting-row">
            <div className="setting-text">
              <span className="setting-label">{t.gameLabel}</span>
              <span className="setting-desc">{t.gameDesc}</span>
            </div>
            <Switch
              label={t.gameLabel}
              value={settings.gameMode !== false}
              onChange={(gameMode) => change({ gameMode })}
            />
          </div>
        )}

        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">{t.normalizeLabel}</span>
            <span className="setting-desc">{t.normalizeDesc}</span>
          </div>
          <Switch
            label={t.normalizeLabel}
            value={settings.normalizeVolume}
            onChange={(normalizeVolume) => change({ normalizeVolume })}
          />
        </div>

        <div className="setting-row">
          <div className="setting-text">
            <span className="setting-label">{t.uncensoredLabel}</span>
            <span className="setting-desc">{t.uncensoredDesc}</span>
          </div>
          <Switch
            label={t.uncensoredLabel}
            value={settings.uncensored !== false}
            onChange={(uncensored) => change({ uncensored })}
          />
        </div>

        <div className="setting-row">
          <span className="setting-label">{t.autoplayLabel}</span>
          <Switch
            label={t.autoplayLabel}
            value={settings.autoplayRadio}
            onChange={(autoplayRadio) => change({ autoplayRadio })}
          />
        </div>

        <div className="setting-row">
          <span className="setting-label">
            {updateInfo?.hasUpdate
              ? `${t.updateAvailable}: v${updateInfo.latestVersion}`
              : updateInfo ? `${t.upToDate} (v${updateInfo.currentVersion})` : t.updateUnknown}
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
