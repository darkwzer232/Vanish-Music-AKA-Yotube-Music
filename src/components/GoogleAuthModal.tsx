import React, { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { X, ExternalLink, CheckCircle2, Globe, KeyRound, ShieldAlert } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { api } from "../lib/bridge";

export const GoogleAuthModal: React.FC = () => {
  const { authModalOpen, setAuthModalOpen, settings, openGoogleLogin, importGoogleCookies } =
    useAppStore();
  const isEn = settings.language === "en";
  const [tab, setTab] = useState<"browser" | "embedded">("browser");
  const [rawText, setRawText] = useState("");
  const [busy, setBusy] = useState(false);

  const hasValidKey = /SAPISID=|__Secure-3PAPISID=|\tSAPISID\t|\t__Secure-3PAPISID\t/i.test(
    rawText
  );

  const handleImport = async () => {
    if (!rawText.trim() || busy) return;
    setBusy(true);
    const ok = await importGoogleCookies(rawText);
    setBusy(false);
    if (ok) {
      setRawText("");
      setAuthModalOpen(false);
    }
  };

  return (
    <AnimatePresence>
      {authModalOpen && (
        <motion.div
          className="modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={() => setAuthModalOpen(false)}
        >
          <motion.div
            className="auth-modal"
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ type: "spring", stiffness: 420, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="eq-head">
              <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                <KeyRound size={16} style={{ color: "var(--accent)" }} />
                <span style={{ fontSize: 15.5, fontWeight: 800 }}>
                  {isEn ? "Sign in to YouTube Music" : "Вход в YouTube Music"}
                </span>
              </div>
              <button className="icon-btn" onClick={() => setAuthModalOpen(false)}>
                <X size={16} />
              </button>
            </div>

            <div className="seg-tabs" style={{ alignSelf: "flex-start" }}>
              <button
                className={`seg-tab ${tab === "browser" ? "active" : ""}`}
                onClick={() => setTab("browser")}
              >
                {isEn ? "Via Chrome / Edge (Recommended)" : "Через Chrome / Edge (100% работает)"}
              </button>
              <button
                className={`seg-tab ${tab === "embedded" ? "active" : ""}`}
                onClick={() => setTab("embedded")}
              >
                {isEn ? "Built-in Window" : "Встроенное окно"}
              </button>
            </div>

            {tab === "browser" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div className="auth-notice">
                  <ShieldAlert size={15} style={{ color: "var(--accent)", flexShrink: 0, marginTop: 1 }} />
                  <span>
                    {isEn
                      ? "Google blocks embedded Electron sign-in windows on most accounts. Signing in through your own Chrome/Edge bypasses this block completely and stays logged in permanently."
                      : "Google часто блокирует вход во встроенных окнах Electron («браузер небезопасен»). Подключение через твой обычный Chrome/Edge работает безотказно и сохраняет вход навсегда."}
                  </span>
                </div>

                <ol className="auth-steps">
                  <li>
                    {isEn
                      ? "Open YouTube Music in your regular Chrome or Edge (where you are signed in)."
                      : "Открой YouTube Music в обычном Chrome или Edge (где уже выполнен вход в Google)."}
                    <div style={{ marginTop: 6 }}>
                      <button
                        className="btn-ghost"
                        style={{ height: 30, fontSize: 12 }}
                        onClick={() => void api.openExternal("https://music.youtube.com")}
                      >
                        <ExternalLink size={13} />
                        {isEn ? "Open music.youtube.com" : "Открыть music.youtube.com в браузере"}
                      </button>
                    </div>
                  </li>
                  <li>
                    {isEn
                      ? "Press F12 → Network → click any request to music.youtube.com (e.g. browse or next) → Right-click → Copy → Copy as cURL (or copy the Cookie header)."
                      : "Нажми F12 → вкладка Сеть (Network) → обнови страницу (F5) → ПКМ по запросу music.youtube.com → Копировать → Копировать как cURL (или скопируй строку Cookie)."}
                  </li>
                  <li>
                    {isEn
                      ? "Paste it below — Vanish Sound automatically extracts your YouTube session."
                      : "Вставь скопированное ниже — Vanish Sound сам вытащит нужные ключи сессии:"}
                  </li>
                </ol>

                <textarea
                  className="field-input"
                  style={{ height: 92, padding: 10, resize: "none", fontFamily: "JetBrains Mono, monospace", fontSize: 11.5 }}
                  placeholder="curl 'https://music.youtube.com/...' -H 'cookie: ...'  /  Copy as fetch  /  cookies.txt"
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                />

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <div style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
                    {hasValidKey ? (
                      <span style={{ color: "#4ade80", display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 600 }}>
                        <CheckCircle2 size={14} />
                        {isEn ? "Valid Google session detected" : "Ключ сессии Google найден"}
                      </span>
                    ) : (
                      <span style={{ color: "var(--text-muted)" }}>
                        {isEn ? "Supports cURL (bash/cmd), fetch, Cookie, cookies.txt" : "Поддержка: cURL (bash/cmd), fetch, Cookie, cookies.txt"}
                      </span>
                    )}
                  </div>

                  <button
                    className="btn-primary"
                    disabled={!rawText.trim() || busy}
                    style={{ opacity: !rawText.trim() || busy ? 0.5 : 1 }}
                    onClick={() => void handleImport()}
                  >
                    {busy
                      ? "..."
                      : isEn
                        ? "Connect Account"
                        : "Войти в аккаунт"}
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.55 }}>
                  {isEn
                    ? "Opens a Chromium login window with Google Chrome Client Hints. If Google still says the browser may not be secure, use the Chrome / Edge tab."
                    : "Откроет встроенное окно Chromium с заголовками Google Chrome. Если Google снова напишет «браузер небезопасен» — просто переключись на первую вкладку «Через Chrome / Edge»."}
                </div>
                <div>
                  <button
                    className="btn-primary"
                    onClick={() => {
                      setAuthModalOpen(false);
                      void openGoogleLogin();
                    }}
                  >
                    <Globe size={14} />
                    {isEn ? "Open Embedded Google Login" : "Открыть встроенное окно Google"}
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
