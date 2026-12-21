import { useEffect, useState } from "react";
import { Cloud, LogIn, LogOut, Play, RefreshCw } from "lucide-react";
import { api } from "../../lib/bridge";
import { useAppStore } from "../../store/useAppStore";
import type { AppSettings, SyncStatus } from "../../types/music";

interface Props {
  draft: AppSettings;
  setDraft: (next: AppSettings) => void;
  saveSettings: (next: AppSettings) => Promise<void>;
  isEn: boolean;
}

/** Device sync through the user's own Supabase project (Tauri app only; hidden elsewhere). */
export function SyncSettings({ draft, setDraft, saveSettings, isEn }: Props) {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [pending, setPending] = useState<"signin" | "sync" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const playTrack = useAppStore((s) => s.playTrack);

  useEffect(() => {
    void api.getSyncStatus().then(setStatus);
    return api.listenEvent<SyncStatus>("sync-status", setStatus);
  }, []);

  if (!status) return null;

  const run = async (kind: "signin" | "sync", fn: () => Promise<SyncStatus>) => {
    setPending(kind);
    setError(null);
    try {
      setStatus(await fn());
    } catch (err) {
      setError(String(err));
    } finally {
      setPending(null);
    }
  };

  const remote = status.remoteSession;
  const when = status.lastSync ? new Date(status.lastSync).toLocaleTimeString() : null;
  const line = status.signedIn
    ? `${isEn ? "Signed in" : "Вход выполнен"}: ${status.email || "GitHub"}${when ? ` · ${isEn ? "synced" : "синхронизировано"} ${when}` : ""}`
    : isEn
      ? "Library, playlists, settings and the current track on all your devices"
      : "Войдите через GitHub — библиотека, плейлисты, настройки и текущий трек будут на всех ваших устройствах";

  return (
    <section className="settings-group">
      <div className="settings-group-title">
        <Cloud size={16} style={{ color: "var(--accent)" }} />
        {isEn ? "Device sync" : "Синхронизация устройств"}
        <span style={{ marginLeft: "auto", fontSize: 12, color: status.error || error ? "#f87171" : "var(--text-dim)" }}>
          {status.busy ? (isEn ? "Syncing…" : "Синхронизация…") : error || status.error || ""}
        </span>
      </div>

      <div className="setting-row">
        <span className="setting-label">{line}</span>
        <div style={{ display: "flex", gap: 8 }}>
          {status.signedIn ? (
            <>
              <button className="btn-ghost" style={{ height: 34, fontSize: 12 }} disabled={pending !== null} onClick={() => run("sync", api.syncNow)}>
                <RefreshCw size={13} /> {isEn ? "Sync now" : "Синхронизировать"}
              </button>
              <button className="btn-ghost" style={{ height: 34, fontSize: 12 }} onClick={() => run("sync", api.syncSignOut)}>
                <LogOut size={13} /> {isEn ? "Sign out" : "Выйти"}
              </button>
            </>
          ) : (
            <button
              className="btn-ghost"
              style={{ height: 34, fontSize: 12 }}
              disabled={pending === "signin"}
              onClick={() =>
                run("signin", async () => {
                  await saveSettings(draft);
                  return api.syncSignIn();
                })
              }
            >
              <LogIn size={13} />{" "}
              {pending === "signin"
                ? isEn
                  ? "Finish in the browser…"
                  : "Завершите вход в браузере…"
                : isEn
                  ? "Sign in with GitHub"
                  : "Войти через GitHub"}
            </button>
          )}
        </div>
      </div>

      {/* Everyone uses the built-in project; only someone running their own opens this. */}
      <details className="sync-advanced" open={!!(draft.syncUrl || draft.syncKey)}>
        <summary>{isEn ? "Own Supabase server (advanced)" : "Свой сервер Supabase (для опытных)"}</summary>
      <div className="setting-row">
        <div className="setting-text">
          <span className="setting-label">{isEn ? "Supabase project URL" : "Адрес проекта Supabase"}</span>
          <span className="setting-desc">https://xxxx.supabase.co · {isEn ? "see" : "см."} docs/sync-setup.md</span>
        </div>
        <input
          className="field-input"
          style={{ width: 260, fontFamily: "var(--font-mono)", fontSize: 12 }}
          placeholder="https://xxxx.supabase.co"
          value={draft.syncUrl || ""}
          onChange={(e) => setDraft({ ...draft, syncUrl: e.target.value })}
        />
        </div>
        <div className="setting-row">
        <div className="setting-text">
          <span className="setting-label">{isEn ? "Publishable key" : "Публичный ключ (publishable)"}</span>
          <span className="setting-desc">Project Settings → API Keys</span>
        </div>
        <input
          className="field-input"
          style={{ width: 260, fontFamily: "var(--font-mono)", fontSize: 12 }}
          placeholder="sb_publishable_…"
          value={draft.syncKey || ""}
          onChange={(e) => setDraft({ ...draft, syncKey: e.target.value })}
        />
        </div>
        <p className="setting-desc">
          {isEn
            ? "Leave empty to use the Vanish Sound server. Changing the server signs you out here."
            : "Оставьте пустым — будет сервер Vanish Sound. Смена сервера выполняет выход на этом устройстве."}
        </p>
      </details>

      {remote?.track && (
        <div className="setting-row">
          <span className="setting-label">
            {isEn ? "Playing on" : "Сейчас на"} {remote.device}: {remote.track.title} — {remote.track.artist}
          </span>
          <button
            className="btn-ghost"
            style={{ height: 34, fontSize: 12 }}
            onClick={() => {
              const queue = remote.queue.length ? remote.queue : [remote.track!];
              void playTrack(remote.track!, queue, remote.positionSec);
            }}
          >
            <Play size={13} /> {isEn ? "Continue here" : "Продолжить здесь"}
          </button>
        </div>
      )}
    </section>
  );
}
