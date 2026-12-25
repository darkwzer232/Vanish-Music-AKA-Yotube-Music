import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  X,
  ExternalLink,
  CheckCircle2,
  Globe,
  KeyRound,
  ShieldCheck,
  Loader2,
  ClipboardPaste,
  Upload,
  AlertCircle,
  Compass,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { api } from "../lib/bridge";
import { isTauri } from "../lib/tauriVanish";

// The Tauri app signs in through its own player window only: the system-browser handoff and the
// cookie import are not ported there (their API answers "nothing found" / false), so hide them.
const ONLY_EMBEDDED = isTauri();

interface DetectedBrowser {
  id: string;
  name: string;
  exePath: string;
}

interface ExternalAuthProgress {
  active: boolean;
  browserName: string | null;
  status: "idle" | "launching" | "waiting" | "importing" | "success" | "cancelled" | "error";
  message: string | null;
}

export const GoogleAuthModal: React.FC = () => {
  const { authModalOpen, setAuthModalOpen, settings, openGoogleLogin, importGoogleCookies } = useAppStore(
    useShallow((s) => ({
      authModalOpen: s.authModalOpen,
      setAuthModalOpen: s.setAuthModalOpen,
      settings: s.settings,
      openGoogleLogin: s.openGoogleLogin,
      importGoogleCookies: s.importGoogleCookies,
    }))
  );
  const isEn = settings.language === "en";
  const [tab, setTab] = useState<"auto" | "embedded" | "import">(
    ONLY_EMBEDDED ? "embedded" : "auto"
  );
  const [browsers, setBrowsers] = useState<DetectedBrowser[]>([]);
  const [progress, setProgress] = useState<ExternalAuthProgress>({
    active: false,
    browserName: null,
    status: "idle",
    message: null,
  });
  const [rawText, setRawText] = useState("");
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!authModalOpen) return;
    let active = true;
    const off = api.listenEvent<ExternalAuthProgress>("external-auth-progress", (st) => {
      if (!active) return;
      setProgress(st);
      if (st.status === "success") {
        setAuthModalOpen(false);
      }
    });

    if (ONLY_EMBEDDED) {
      return () => {
        active = false;
        off();
      };
    }
    void Promise.all([api.getDetectedBrowsers(), api.getExternalAuthProgress()]).then(
      ([list, cur]) => {
        if (!active) return;
        setBrowsers(list);
        setProgress(cur);
        if (list.length === 0) {
          setTab((cur) => (cur === "auto" ? "import" : cur));
        }
      }
    );

    return () => {
      active = false;
      off();
    };
  }, [authModalOpen]);

  const hasValidKey =
    /SAPISID=|__Secure-3PAPISID=|\tSAPISID\t|\t__Secure-3PAPISID\t|"name"\s*:\s*"(__Secure-3P|__Secure-1P)?SAPISID"|System\.Net\.Cookie\(\s*["'](__Secure-3P|__Secure-1P)?SAPISID["']/i.test(
      rawText
    );

  const handleImport = async (inputText = rawText) => {
    if (!inputText.trim() || busy) return;
    setBusy(true);
    const ok = await importGoogleCookies(inputText);
    setBusy(false);
    if (ok) {
      setRawText("");
      setAuthModalOpen(false);
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setRawText(text);
      }
    } catch {
      // clipboard permission unavailable
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setRawText(content);
      if (content.trim()) {
        await handleImport(content);
      }
    } finally {
      e.target.value = "";
    }
  };

  const handleClose = () => {
    if (progress.active) {
      void api.cancelExternalGoogleLogin();
    }
    setAuthModalOpen(false);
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
          onClick={handleClose}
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
              <button className="icon-btn" onClick={handleClose}>
                <X size={16} />
              </button>
            </div>

            {!ONLY_EMBEDDED && (
            <div className="seg-tabs" style={{ alignSelf: "flex-start", maxWidth: "100%" }}>
              <button
                className={`seg-tab ${tab === "auto" ? "active" : ""}`}
                onClick={() => setTab("auto")}
              >
                {isEn ? "System Browser (1-Click)" : "Через браузер (1 клик)"}
              </button>
              <button
                className={`seg-tab ${tab === "embedded" ? "active" : ""}`}
                onClick={() => setTab("embedded")}
              >
                {isEn ? "Built-in Window" : "Встроенное окно"}
              </button>
              <button
                className={`seg-tab ${tab === "import" ? "active" : ""}`}
                onClick={() => setTab("import")}
              >
                {isEn ? "Import Session / File" : "Импорт сессии / файла"}
              </button>
            </div>
            )}

            {tab === "auto" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
                <div className="auth-notice">
                  <ShieldCheck
                    size={16}
                    style={{ color: "var(--accent)", flexShrink: 0, marginTop: 1 }}
                  />
                  <span>
                    {isEn
                      ? "Opens a real Chrome / Edge sign-in window (completely bypasses Google's \"This browser may not be secure\" block). Once you finish signing in, the window closes automatically and your account connects instantly."
                      : "Открывает реальное окно входа Google Chrome / Edge — полностью обходит блокировку Google «браузер небезопасен». Как только войдёшь в аккаунт, окно закроется само, а плейлисты и рекомендации загрузятся автоматически."}
                  </span>
                </div>

                {progress.active ? (
                  <div className="auth-waiting-card">
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <Loader2 size={18} className="spin" style={{ color: "var(--accent)" }} />
                      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                        <span style={{ fontSize: 13.5, fontWeight: 700 }}>
                          {progress.status === "launching"
                            ? isEn
                              ? `Opening ${progress.browserName || "browser"}...`
                              : `Запуск ${progress.browserName || "браузера"}...`
                            : progress.status === "importing"
                              ? isEn
                                ? "Capturing YouTube Music session..."
                                : "Сохранение сессии YouTube Music..."
                              : isEn
                                ? `Waiting for sign-in in ${progress.browserName || "browser"}...`
                                : `Ожидание входа в ${progress.browserName || "браузере"}...`}
                        </span>
                        <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                          {isEn
                            ? "Enter your Google email, password & 2FA in the opened window. Do not close it until YouTube Music loads."
                            : "Введи логин, пароль и 2FA в открывшемся окне. После перехода на music.youtube.com окно закроется само."}
                        </span>
                      </div>
                    </div>
                    <button
                      className="btn-ghost"
                      style={{ height: 32, fontSize: 12, alignSelf: "flex-start" }}
                      onClick={() => void api.cancelExternalGoogleLogin()}
                    >
                      {isEn ? "Cancel" : "Отмена"}
                    </button>
                  </div>
                ) : (
                  <>
                    {browsers.length > 0 ? (
                      <div className="auth-browser-grid">
                        {browsers.map((b, idx) => (
                          <button
                            key={b.id}
                            className={`auth-browser-btn ${idx === 0 ? "primary" : ""}`}
                            onClick={() => void api.startExternalGoogleLogin(b.id)}
                          >
                            <Globe size={16} style={{ color: idx === 0 ? "var(--accent)" : undefined }} />
                            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
                              <span style={{ fontSize: 13, fontWeight: 700 }}>{b.name}</span>
                              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                                {idx === 0
                                  ? isEn
                                    ? "Recommended · Automatic sign-in"
                                    : "Рекомендуется · Автоматический вход"
                                  : isEn
                                    ? "Automatic sign-in"
                                    : "Автоматический вход"}
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="auth-waiting-card">
                        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                          <AlertCircle size={15} style={{ color: "#fbbf24" }} />
                          <span>
                            {isEn
                              ? "No Chrome / Edge / Brave detected automatically. Use the Built-in Window or Import Session tab."
                              : "Chrome / Edge / Brave не найдены автоматически. Используй вкладку «Встроенное окно» или «Импорт сессии»."}
                          </span>
                        </div>
                      </div>
                    )}

                    {progress.status === "error" && progress.message && (
                      <div style={{ fontSize: 12, color: "#fb7185", display: "flex", alignItems: "center", gap: 6 }}>
                        <AlertCircle size={14} />
                        <span>{progress.message}</span>
                      </div>
                    )}

                    <div style={{ fontSize: 11.5, color: "var(--text-muted)", lineHeight: 1.5 }}>
                      {isEn
                        ? "Uses an isolated temporary login profile — never reads your personal browser passwords or history. Already logged in? Switch to Import Session."
                        : "Используется чистый временный профиль — твои личные пароли и история браузера не затрагиваются. Уже вошёл в Chrome? Можно также подключить через «Импорт сессии»."}
                    </div>
                  </>
                )}
              </div>
            )}

            {tab === "embedded" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
                <div style={{ fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.55 }}>
                  {isEn
                    ? "Sign in directly inside Vanish Sound with aligned Chrome Client Hints. Try the YouTube Music route first — it provides authentic YouTube referrer & cookies before Google Sign-In."
                    : "Вход прямо внутри Vanish Sound с синхронизированными заголовками Chrome. Сначала попробуй вход через страницу music.youtube.com (нажми «Войти» в правом верхнем углу). Если Google напишет «браузер небезопасен» — используй первую вкладку «Через браузер (1 клик)»."}
                </div>

                <div className="auth-browser-grid">
                  <button
                    className="auth-browser-btn primary"
                    onClick={() => {
                      setAuthModalOpen(false);
                      void openGoogleLogin("ytm-first");
                    }}
                  >
                    <Compass size={16} style={{ color: "var(--accent)" }} />
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
                      <span style={{ fontSize: 13, fontWeight: 700 }}>
                        {isEn ? "Via music.youtube.com (Best)" : "Через music.youtube.com (лучше обходит)"}
                      </span>
                      <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                        {isEn
                          ? "Click Sign In on YouTube Music inside the window"
                          : "Откроет сайт YTM — нажми «Войти» в правом верхнем углу"}
                      </span>
                    </div>
                  </button>

                  <button
                    className="auth-browser-btn"
                    onClick={() => {
                      setAuthModalOpen(false);
                      void openGoogleLogin("direct");
                    }}
                  >
                    <Globe size={16} />
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
                      <span style={{ fontSize: 13, fontWeight: 700 }}>
                        {isEn ? "Direct Google ServiceLogin" : "Прямое окно accounts.google.com"}
                      </span>
                      <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                        {isEn
                          ? "Opens Google account prompt immediately"
                          : "Сразу открывает форму ввода почты и пароля"}
                      </span>
                    </div>
                  </button>
                </div>
              </div>
            )}

            {tab === "import" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
                <ol className="auth-steps">
                  <li>
                    {isEn
                      ? "Open YouTube Music in your daily browser (Chrome, Edge, Firefox, Brave) where you are already signed in."
                      : "Открой YouTube Music в своём обычном браузере (Chrome, Edge, Firefox, Brave), где уже выполнен вход."}
                    <div style={{ marginTop: 6, display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        className="btn-ghost"
                        style={{ height: 30, fontSize: 12 }}
                        onClick={() => void api.openExternal("https://music.youtube.com")}
                      >
                        <ExternalLink size={13} />
                        {isEn ? "Open music.youtube.com" : "Открыть music.youtube.com"}
                      </button>
                      <button
                        className="btn-ghost"
                        style={{ height: 30, fontSize: 12 }}
                        onClick={() => void handlePasteClipboard()}
                      >
                        <ClipboardPaste size={13} />
                        {isEn ? "Paste from Clipboard" : "Вставить из буфера"}
                      </button>
                      <button
                        className="btn-ghost"
                        style={{ height: 30, fontSize: 12 }}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Upload size={13} />
                        {isEn ? "Load cookies.txt / JSON" : "Загрузить .txt / .json"}
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".txt,.json"
                        style={{ display: "none" }}
                        onChange={(e) => void handleFileUpload(e)}
                      />
                    </div>
                  </li>
                  <li>
                    {isEn
                      ? "Press F12 → Network → F5 → right-click any request to music.youtube.com → Copy as cURL / PowerShell / fetch (or export via Cookie-Editor JSON / cookies.txt)."
                      : "Нажми F12 → Сеть (Network) → F5 → ПКМ по запросу music.youtube.com → Копировать как cURL / PowerShell / fetch (или загрузи файл из Cookie-Editor / cookies.txt)."}
                  </li>
                </ol>

                <textarea
                  className="field-input"
                  style={{
                    height: 90,
                    padding: 10,
                    resize: "none",
                    fontFamily: "var(--font-mono)",
                    fontSize: 11.5,
                  }}
                  placeholder="curl / Copy as PowerShell / Copy as fetch / Cookie-Editor JSON / cookies.txt / Cookie:"
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                />

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <div style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
                    {hasValidKey ? (
                      <span
                        style={{
                          color: "#4ade80",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                          fontWeight: 600,
                        }}
                      >
                        <CheckCircle2 size={14} />
                        {isEn ? "Valid Google session detected" : "Ключ сессии Google найден"}
                      </span>
                    ) : (
                      <span style={{ color: "var(--text-muted)" }}>
                        {isEn
                          ? "Supports cURL, PowerShell, fetch, JSON, cookies.txt"
                          : "Форматы: cURL, PowerShell, fetch, JSON, cookies.txt"}
                      </span>
                    )}
                  </div>

                  <button
                    className="btn-primary"
                    disabled={!rawText.trim() || busy}
                    style={{ opacity: !rawText.trim() || busy ? 0.5 : 1 }}
                    onClick={() => void handleImport()}
                  >
                    {busy ? "..." : isEn ? "Connect Account" : "Войти в аккаунт"}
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
