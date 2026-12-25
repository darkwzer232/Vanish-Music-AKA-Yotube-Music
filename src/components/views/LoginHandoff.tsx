import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Smartphone, LogIn } from "lucide-react";
import { isMobile } from "../../lib/platform";

const errText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

/**
 * Google refuses sign-in inside apps on phones, so the signed-in computer hands its session
 * over with a one-time code (src-tauri/src/handoff.rs).
 */
export const LoginHandoff: React.FC<{ isEn: boolean; loggedIn: boolean }> = ({ isEn, loggedIn }) => {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [left, setLeft] = useState(0);

  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);

  const send = async () => {
    setBusy(true);
    setMsg(null);
    try {
      setCode(await invoke<string>("handoff_send"));
      setLeft(600);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  const receive = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await invoke("handoff_receive", { code });
      setCode("");
      setMsg({ ok: true, text: isEn ? "Signed in" : "Вход выполнен" });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  const note = msg && (
    <div style={{ fontSize: 12.5, marginTop: 8, color: msg.ok ? "#4ade80" : "#f87171" }}>{msg.text}</div>
  );

  if (isMobile) {
    return (
      <div>
        <div className="setting-desc" style={{ lineHeight: 1.5, marginBottom: 10 }}>
          {isEn
            ? "Google does not allow signing in inside apps on phones. Sign in on the computer, press “Send sign-in to phone” there and type the code here."
            : "Google не даёт входить внутри приложений на телефоне. Войдите на компьютере, нажмите там «Передать вход на телефон» и введите код здесь."}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            className="field-input"
            style={{ flex: "1 1 160px", fontFamily: "var(--font-mono)", letterSpacing: 2, textTransform: "uppercase" }}
            placeholder="XXXXX-XXXXX"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <button className="btn-primary" disabled={busy || code.replace(/[^0-9a-z]/gi, "").length < 10} onClick={() => void receive()}>
            <LogIn size={14} /> {busy ? (isEn ? "Signing in…" : "Вхожу…") : isEn ? "Sign in" : "Войти"}
          </button>
        </div>
        {note}
      </div>
    );
  }

  if (!loggedIn) return null;
  return (
    <div>
      <button className="chrome-pill" style={{ fontSize: 11.5 }} disabled={busy} onClick={() => void send()}>
        <Smartphone size={12} />
        {isEn ? "Send sign-in to phone" : "Передать вход на телефон"}
      </button>
      {code && left > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 26, fontWeight: 700, letterSpacing: 3 }}>{code}</div>
          <div className="setting-desc">
            {isEn
              ? `Type it on the phone: Settings → Google Account. Valid ${Math.ceil(left / 60)} min, once. Never share this code: it signs in to your YouTube account.`
              : `Введите его на телефоне: Настройки → Аккаунт Google. Действует ${Math.ceil(left / 60)} мин, один раз. Никому не сообщайте код: он даёт вход в ваш аккаунт YouTube.`}
          </div>
        </div>
      )}
      {note}
    </div>
  );
};
