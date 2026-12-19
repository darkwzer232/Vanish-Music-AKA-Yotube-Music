import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Link2,
  FileText,
  UserRound,
  Loader2,
  Check,
  AlertTriangle,
  X,
  ChevronDown,
  ChevronRight,
  Play,
  FolderOpen,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../../store/useAppStore";
import { importApi } from "../../lib/importBridge";
import { formatTime } from "../../lib/format";
import type {
  ImportAccountStatus,
  ImportedCollection,
  ImportJobProgress,
  ImportJobResult,
  MatchedTrack,
} from "../../types/import";
import type { Track } from "../../types/music";

type SourceTab = "link" | "file" | "account";
type Service = keyof ImportAccountStatus;
type Phase = "pick" | "matching" | "review" | "saved";

const SERVICE_LABEL: Record<ImportedCollection["service"], string> = {
  spotify: "Spotify",
  yandex: "Яндекс Музыка",
  soundcloud: "SoundCloud",
  file: "Файл",
};

const SPOTIFY_CLIENT_KEY = "vanish.import.spotifyClientId";

export const ImportView: React.FC = () => {
  const { pushToast, setTab, playTrack } = useAppStore(
    useShallow((s) => ({ pushToast: s.pushToast, setTab: s.setTab, playTrack: s.playTrack }))
  );

  const [phase, setPhase] = useState<Phase>("pick");
  const [sourceTab, setSourceTab] = useState<SourceTab>("link");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<string | null>(null);

  const [link, setLink] = useState("");
  const [pasted, setPasted] = useState("");
  const [accounts, setAccounts] = useState<ImportAccountStatus>({ spotify: false, yandex: false, soundcloud: false });
  const [spotifyClientId, setSpotifyClientId] = useState(() => localStorage.getItem(SPOTIFY_CLIENT_KEY) || "");
  const [redirectUri, setRedirectUri] = useState("");

  const [collections, setCollections] = useState<ImportedCollection[]>([]);
  const [selectedCols, setSelectedCols] = useState<Set<string>>(new Set());

  const jobIdRef = useRef<string>("");
  /** A match job is in flight (cancelled when the user leaves the screen). */
  const matchingRef = useRef(false);
  const [progress, setProgress] = useState<ImportJobProgress | null>(null);
  const [result, setResult] = useState<ImportJobResult | null>(null);
  /** key `${colIdx}:${trackIdx}` -> included in save */
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [likesToFavorites, setLikesToFavorites] = useState(true);
  const [openCol, setOpenCol] = useState<number | null>(null);
  const [savedCount, setSavedCount] = useState(0);

  useEffect(() => {
    void importApi.accountStatus().then((r) => r.ok && setAccounts(r.data));
    void importApi.spotifyRedirectUri().then(setRedirectUri);
    const offProgress = importApi.onProgress((p) => {
      if (p.jobId === jobIdRef.current) setProgress(p);
    });
    const offStage = importApi.onStage(setStage);
    return () => {
      offProgress();
      offStage();
      // Leaving the screen mid-match used to keep searching YouTube Music in the background.
      if (matchingRef.current && jobIdRef.current) void importApi.cancel(jobIdRef.current);
    };
  }, []);

  const addCollections = useCallback((cols: ImportedCollection[]) => {
    if (!cols.length) return;
    setCollections((prev) => {
      const byId = new Map(prev.map((c) => [c.id, c]));
      for (const c of cols) byId.set(c.id, c);
      return [...byId.values()];
    });
    setSelectedCols((prev) => {
      const next = new Set(prev);
      for (const c of cols) next.add(c.id);
      return next;
    });
  }, []);

  const run = useCallback(
    async <T,>(label: string, fn: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>) => {
      setBusy(label);
      setError(null);
      setStage(null);
      try {
        const r = await fn();
        if (!r.ok) {
          setError(r.error);
          return null;
        }
        return r.data;
      } catch (err) {
        setError(String(err));
        return null;
      } finally {
        setBusy(null);
        setStage(null);
      }
    },
    []
  );

  const loadLink = async () => {
    const cols = await run("link", () => importApi.loadLink(link));
    if (cols) {
      addCollections(cols);
      setLink("");
    }
  };

  const loadPasted = async () => {
    const cols = await run("text", () => importApi.loadText(pasted, "Мой список"));
    if (cols) {
      addCollections(cols);
      setPasted("");
    }
  };

  const pickFiles = async () => {
    const cols = await run("files", () => importApi.pickFiles());
    if (cols) addCollections(cols);
  };

  const connect = async (service: Service) => {
    if (service === "spotify") localStorage.setItem(SPOTIFY_CLIENT_KEY, spotifyClientId.trim());
    const cid = /^[a-f0-9]{32}$/i.test(spotifyClientId.trim()) ? spotifyClientId.trim() : undefined;
    const st = await run(`connect-${service}`, () => importApi.connect(service, service === "spotify" ? cid : undefined));
    if (st) setAccounts(st);
  };

  const disconnect = async (service: Service) => {
    const st = await run(`disconnect-${service}`, () => importApi.disconnect(service));
    if (st) setAccounts(st);
  };

  const loadAccount = async (service: Service) => {
    const cols = await run(`account-${service}`, () => importApi.loadAccount(service));
    if (cols) addCollections(cols);
  };

  const chosen = collections.filter((c) => selectedCols.has(c.id));
  const chosenTracks = chosen.reduce((n, c) => n + c.tracks.length, 0);

  const startMatching = async () => {
    if (!chosen.length) return;
    const jobId = `job_${Date.now().toString(36)}`;
    jobIdRef.current = jobId;
    setProgress({ jobId, state: "matching", collectionName: chosen[0].name, done: 0, total: chosen[0].tracks.length, matched: 0, weak: 0, missing: 0 });
    setPhase("matching");
    setError(null);
    matchingRef.current = true;
    const r = await importApi.match(jobId, chosen).finally(() => {
      if (jobIdRef.current === jobId) matchingRef.current = false;
    });
    if (!r.ok) {
      setError(r.error);
      setPhase("pick");
      return;
    }
    // Weak matches start unchecked: the user confirms them in the review list
    const ex = new Set<string>();
    r.data.collections.forEach((c, ci) =>
      c.results.forEach((m, ti) => {
        if (m.status !== "matched") ex.add(`${ci}:${ti}`);
      })
    );
    setExcluded(ex);
    setResult(r.data);
    setOpenCol(null);
    setPhase("review");
  };

  const cancelMatching = () => {
    if (jobIdRef.current) void importApi.cancel(jobIdRef.current);
  };

  const toSave = useMemo(() => {
    if (!result) return [];
    return result.collections.map((c, ci) => {
      const seen = new Set<string>();
      const tracks: Track[] = [];
      c.results.forEach((m, ti) => {
        if (!m.match || excluded.has(`${ci}:${ti}`) || seen.has(m.match.id)) return;
        seen.add(m.match.id);
        tracks.push(m.match);
      });
      return { name: c.collection.name, kind: c.collection.kind, tracks };
    });
  }, [result, excluded]);
  const toSaveCount = toSave.reduce((n, i) => n + i.tracks.length, 0);

  const save = async () => {
    const r = await run("save", () => importApi.save({ items: toSave, likesToFavorites }));
    if (!r) return;
    useAppStore.setState({ library: r.library });
    setSavedCount(r.added);
    setPhase("saved");
    pushToast(`Импортировано песен: ${r.added}`, "accent");
  };

  const reset = () => {
    setPhase("pick");
    setCollections([]);
    setSelectedCols(new Set());
    setResult(null);
    setProgress(null);
    setError(null);
  };

  const toggleExcluded = (key: string) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // ───────────────────────── render ─────────────────────────

  return (
    <div className="import-wrap">
      <header className="import-head">
        <h1 className="greeting-title">Перенос музыки</h1>
        <p className="import-lead">
          Лайки и плейлисты из Spotify, Яндекс Музыки и SoundCloud. Каждую песню я найду на YouTube Music и сохраню в
          медиатеку Vanish.
        </p>
      </header>

      <ol className="import-steps" aria-label="Шаги импорта">
        {(["Источник", "Поиск совпадений", "Проверка и сохранение"] as const).map((label, i) => {
          const idx = phase === "pick" ? 0 : phase === "matching" ? 1 : 2;
          return (
            <li key={label} className={i === idx ? "active" : i < idx ? "done" : ""}>
              <span className="import-step-num">{i < idx ? <Check size={12} /> : i + 1}</span>
              {label}
            </li>
          );
        })}
      </ol>

      {error && (
        <div className="import-alert" role="alert">
          <AlertTriangle size={15} />
          <span>{error}</span>
          <button className="icon-btn" aria-label="Скрыть" onClick={() => setError(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {phase === "pick" && (
        <>
          <div className="seg-tabs" role="tablist">
            {(
              [
                ["link", "Ссылка", <Link2 key="i" size={13} />],
                ["file", "Файл или список", <FileText key="i" size={13} />],
                ["account", "Аккаунт", <UserRound key="i" size={13} />],
              ] as const
            ).map(([id, label, icon]) => (
              <button
                key={id}
                role="tab"
                aria-selected={sourceTab === id}
                className={`seg-tab ${sourceTab === id ? "active" : ""}`}
                onClick={() => setSourceTab(id)}
              >
                <span className="import-tab-icon">{icon}</span>
                {label}
              </button>
            ))}
          </div>

          <section className="import-card">
            {sourceTab === "link" && (
              <>
                <form
                  className="import-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (link.trim()) void loadLink();
                  }}
                >
                  <input
                    className="field-input import-grow"
                    placeholder="https://open.spotify.com/playlist/…  ·  music.yandex.ru/…  ·  soundcloud.com/…/sets/…"
                    value={link}
                    onChange={(e) => setLink(e.target.value)}
                    aria-label="Ссылка на плейлист или альбом"
                  />
                  <button className="btn-primary" type="submit" disabled={!link.trim() || busy !== null}>
                    {busy === "link" ? <Loader2 size={14} className="spin" /> : null} Загрузить
                  </button>
                </form>
                <ul className="import-hints">
                  <li>
                    <b>Spotify</b> — плейлист, альбом или трек. Без входа видны первые 100 песен плейлиста.
                  </li>
                  <li>
                    <b>Яндекс Музыка</b> — публичный плейлист или альбом.
                  </li>
                  <li>
                    <b>SoundCloud</b> — сет (плейлист), профиль или страница лайков: <code>soundcloud.com/имя</code> импортирует лайки.
                  </li>
                </ul>
              </>
            )}

            {sourceTab === "file" && (
              <>
                <div className="import-row">
                  <button className="btn-primary" onClick={() => void pickFiles()} disabled={busy !== null}>
                    {busy === "files" ? <Loader2 size={14} className="spin" /> : <FolderOpen size={14} />} Выбрать файлы
                  </button>
                  <span className="setting-desc">JSON, CSV, M3U или TXT; можно несколько сразу</span>
                </div>
                <ul className="import-hints">
                  <li>
                    <b>Весь Spotify</b>: запросите «Данные аккаунта» в настройках конфиденциальности Spotify и выберите
                    из архива <code>YourLibrary.json</code> и <code>Playlist*.json</code>.
                  </li>
                  <li>
                    <b>CSV</b> из Exportify, TuneMyMusic, Soundiiz и похожих сервисов.
                  </li>
                </ul>
                <label className="setting-label" htmlFor="import-paste">
                  Или вставьте список, по песне на строку
                </label>
                <textarea
                  id="import-paste"
                  className="field-input import-textarea"
                  placeholder={"Кино — Группа крови\nDaft Punk - Get Lucky\nRadiohead – Creep 3:56"}
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  rows={6}
                />
                <div className="import-row">
                  <button className="btn-ghost" onClick={() => void loadPasted()} disabled={!pasted.trim() || busy !== null}>
                    {busy === "text" ? <Loader2 size={14} className="spin" /> : null} Разобрать список
                  </button>
                </div>
              </>
            )}

            {sourceTab === "account" && (
              <div className="import-services">
                <ServiceCard
                  name="Spotify"
                  connected={accounts.spotify}
                  busy={busy}
                  service="spotify"
                  onConnect={connect}
                  onDisconnect={disconnect}
                  onLoad={loadAccount}
                  extra={
                    !accounts.spotify && (
                      <div className="import-spotify-setup">
                        <p className="setting-desc">
                          Откроется ваш Chrome или Edge с чистым окном — войдите любым способом (почта, Google, Apple).
                          Окно закроется само, импортируются «Любимые треки» и плейлисты.
                        </p>
                        <details className="import-advanced">
                          <summary>Свой Client ID разработчика (необязательно)</summary>
                          <p className="setting-desc">
                            Если вход через браузер не сработал: создайте приложение на developer.spotify.com, добавьте
                            Redirect URI <code>{redirectUri}</code> и вставьте Client ID — тогда используется официальный
                            вход Spotify.
                          </p>
                          <input
                            className="field-input"
                            placeholder="Client ID (32 символа)"
                            value={spotifyClientId}
                            onChange={(e) => setSpotifyClientId(e.target.value)}
                            aria-label="Spotify Client ID"
                            spellCheck={false}
                          />
                        </details>
                      </div>
                    )
                  }
                />
                <ServiceCard
                  name="Яндекс Музыка"
                  connected={accounts.yandex}
                  busy={busy}
                  service="yandex"
                  onConnect={connect}
                  onDisconnect={disconnect}
                  onLoad={loadAccount}
                  extra={
                    !accounts.yandex && (
                      <p className="setting-desc">Откроется окно входа Яндекса. «Мне нравится» и все ваши плейлисты.</p>
                    )
                  }
                />
                <ServiceCard
                  name="SoundCloud"
                  connected={accounts.soundcloud}
                  busy={busy}
                  service="soundcloud"
                  onConnect={connect}
                  onDisconnect={disconnect}
                  onLoad={loadAccount}
                  extra={
                    !accounts.soundcloud && (
                      <p className="setting-desc">
                        Откроется ваш Chrome или Edge — войдите любым способом, включая Google; окно закроется само.
                        Импортируются лайки. Без входа: вставьте ссылку на свой профиль во вкладке «Ссылка».
                      </p>
                    )
                  }
                />
                {stage && (
                  <p className="import-stage">
                    <Loader2 size={13} className="spin" /> {stage}
                  </p>
                )}
              </div>
            )}
          </section>

          {collections.length > 0 && (
            <section className="import-card">
              <div className="import-row import-between">
                <h2 className="settings-group-title">Что переносим</h2>
                <span className="setting-desc">
                  {chosen.length} из {collections.length} · {chosenTracks} песен
                </span>
              </div>
              <ul className="import-cols">
                {collections.map((c) => (
                  <li key={c.id}>
                    <label className="import-col">
                      <input
                        type="checkbox"
                        checked={selectedCols.has(c.id)}
                        onChange={() =>
                          setSelectedCols((prev) => {
                            const next = new Set(prev);
                            if (next.has(c.id)) next.delete(c.id);
                            else next.add(c.id);
                            return next;
                          })
                        }
                      />
                      <span className="import-col-main">
                        <span className="item-title">{c.name}</span>
                        <span className="item-sub">
                          {SERVICE_LABEL[c.service]} · {c.kind === "likes" ? "лайки" : "плейлист"} · {c.tracks.length}{" "}
                          песен
                        </span>
                        {c.truncatedNote && <span className="import-note">{c.truncatedNote}</span>}
                      </span>
                    </label>
                    <button
                      className="icon-btn"
                      aria-label={`Убрать ${c.name}`}
                      onClick={() => {
                        setCollections((prev) => prev.filter((x) => x.id !== c.id));
                        setSelectedCols((prev) => {
                          const next = new Set(prev);
                          next.delete(c.id);
                          return next;
                        });
                      }}
                    >
                      <X size={14} />
                    </button>
                  </li>
                ))}
              </ul>
              <div className="import-row">
                <button className="btn-primary" onClick={() => void startMatching()} disabled={!chosen.length || busy !== null}>
                  Найти на YouTube Music
                </button>
                <span className="setting-desc">≈ {Math.max(1, Math.round((chosenTracks * 0.5) / 60))} мин.</span>
              </div>
            </section>
          )}
        </>
      )}

      {phase === "matching" && progress && (
        <section className="import-card" aria-live="polite">
          <div className="import-row import-between">
            <h2 className="settings-group-title">{progress.collectionName}</h2>
            <span className="setting-desc">
              {progress.done} / {progress.total}
            </span>
          </div>
          <div
            className="import-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.done}
          >
            <span style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
          </div>
          <div className="import-counts">
            <span className="ok">
              <Check size={13} /> {progress.matched} найдено
            </span>
            <span className="weak">
              <AlertTriangle size={13} /> {progress.weak} под вопросом
            </span>
            <span className="miss">
              <X size={13} /> {progress.missing} нет
            </span>
          </div>
          <div className="import-row">
            <button className="btn-ghost" onClick={cancelMatching} disabled={progress.state === "cancelled"}>
              Остановить
            </button>
            <span className="setting-desc">Найденное до остановки не потеряется.</span>
          </div>
        </section>
      )}

      {(phase === "review" || phase === "saved") && result && (
        <section className="import-card">
          {phase === "saved" ? (
            <div className="import-done">
              <Check size={22} />
              <div>
                <h2 className="settings-group-title">Готово: {savedCount} песен в медиатеке</h2>
                <p className="setting-desc">Плейлисты появились в боковой панели, лайки — в «Избранном».</p>
              </div>
              <button className="btn-primary" onClick={() => setTab("library")}>
                Открыть медиатеку
              </button>
              <button className="btn-ghost" onClick={reset}>
                Импортировать ещё
              </button>
            </div>
          ) : (
            <>
              <div className="import-row import-between">
                <h2 className="settings-group-title">Проверьте совпадения</h2>
                <span className="setting-desc">Песни «под вопросом» отмечены выключенными — включите те, что подходят.</span>
              </div>
              <ul className="import-results">
                {result.collections.map((c, ci) => {
                  const counts = countStatuses(c.results);
                  const isOpen = openCol === ci;
                  return (
                    <li key={c.collection.id}>
                      <button className="import-result-head" onClick={() => setOpenCol(isOpen ? null : ci)} aria-expanded={isOpen}>
                        {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                        <span className="item-title">{c.collection.name}</span>
                        <span className="import-counts">
                          <span className="ok">{counts.matched}</span>
                          <span className="weak">{counts.weak}</span>
                          <span className="miss">{counts.missing}</span>
                        </span>
                        <span className="setting-desc">в сохранение: {toSave[ci]?.tracks.length ?? 0}</span>
                      </button>
                      {isOpen && (
                        <div className="import-table" role="table">
                          {c.results.map((m, ti) => {
                            const key = `${ci}:${ti}`;
                            return (
                              <div key={key} className={`import-tr ${m.status}`} role="row">
                                <input
                                  type="checkbox"
                                  aria-label="Сохранять эту песню"
                                  disabled={!m.match}
                                  checked={Boolean(m.match) && !excluded.has(key)}
                                  onChange={() => toggleExcluded(key)}
                                />
                                <span className="import-td" role="cell">
                                  <span className="item-title">{m.source.title}</span>
                                  <span className="item-sub">
                                    {m.source.artist || "—"}
                                    {m.source.durationSec ? ` · ${formatTime(m.source.durationSec)}` : ""}
                                  </span>
                                </span>
                                <span className="import-td" role="cell">
                                  {m.match ? (
                                    <>
                                      <span className="item-title">{m.match.title}</span>
                                      <span className="item-sub">
                                        {m.match.artist}
                                        {m.match.durationSec ? ` · ${formatTime(m.match.durationSec)}` : ""}
                                      </span>
                                    </>
                                  ) : (
                                    <span className="item-sub">Не найдено на YouTube Music</span>
                                  )}
                                </span>
                                {m.match && (
                                  <button
                                    className="icon-btn"
                                    aria-label={`Послушать ${m.match.title}`}
                                    onClick={() => void playTrack(m.match!, [m.match!], 0)}
                                  >
                                    <Play size={13} />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              <label className="import-col">
                <input type="checkbox" checked={likesToFavorites} onChange={(e) => setLikesToFavorites(e.target.checked)} />
                <span className="setting-desc">Лайки добавить в «Избранное» (иначе — отдельным плейлистом)</span>
              </label>
              <div className="import-row">
                <button className="btn-primary" onClick={() => void save()} disabled={!toSaveCount || busy !== null}>
                  {busy === "save" ? <Loader2 size={14} className="spin" /> : null} Сохранить {toSaveCount} песен
                </button>
                <button className="btn-ghost" onClick={reset}>
                  Отмена
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
};

function countStatuses(results: MatchedTrack[]) {
  const c = { matched: 0, weak: 0, missing: 0 };
  for (const r of results) c[r.status] += 1;
  return c;
}

const ServiceCard: React.FC<{
  name: string;
  service: Service;
  connected: boolean;
  busy: string | null;
  extra?: React.ReactNode;
  connectDisabled?: boolean;
  onConnect: (s: Service) => void;
  onDisconnect: (s: Service) => void;
  onLoad: (s: Service) => void;
}> = ({ name, service, connected, busy, extra, connectDisabled, onConnect, onDisconnect, onLoad }) => (
  <div className={`import-service ${service}`}>
    <div className="import-row import-between">
      <span className="import-service-name">
        <span className={`status-dot ${connected ? "live" : ""}`} />
        {name}
      </span>
      <span className="import-row">
        {connected ? (
          <>
            <button className="btn-primary" onClick={() => onLoad(service)} disabled={busy !== null}>
              {busy === `account-${service}` ? <Loader2 size={14} className="spin" /> : null} Загрузить мою музыку
            </button>
            <button className="btn-ghost" onClick={() => onDisconnect(service)} disabled={busy !== null}>
              Выйти
            </button>
          </>
        ) : (
          <button className="btn-ghost" onClick={() => onConnect(service)} disabled={busy !== null || connectDisabled}>
            {busy === `connect-${service}` ? <Loader2 size={14} className="spin" /> : null} Войти
          </button>
        )}
      </span>
    </div>
    {extra}
  </div>
);
