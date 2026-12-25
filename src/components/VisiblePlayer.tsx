import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, RotateCw, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { applyView, asStatus, embedUrl, measure, playerMessage, YOUTUBE, type Status, type View } from "../lib/visiblePlayer";
import "./VisiblePlayer.css";

function report(view: View, status: Status, position: number | null = null, duration: number | null = null) {
  return invoke<void>("player_report", { revision: view.revision, status, position, duration });
}

export function VisiblePlayer() {
  const [view, setView] = useState<View | null>(null);
  const [hidden, setHidden] = useState(document.hidden);
  const [dismissed, dismiss] = useState(-1);
  const current = useRef<View | null>(null);

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let disposed = false;
    const accept = (v: View) => {
      if (disposed || v.revision <= (current.current?.revision ?? -1)) return;
      current.current = v;
      setView(v);
      if (v.active && document.hidden) close(v);
    };
    const close = (v: View) => {
      dismiss(v.session);
      void report(v, "closed");
    };
    const onVisibility = () => {
      setHidden(document.hidden);
      if (document.hidden && current.current?.active) close(current.current);
    };
    const onPageHide = () => {
      if (current.current?.active) close(current.current);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    const unlisten = listen<View>("player-view", ({ payload }) => accept(payload));
    void unlisten.then(async () => {
      if (!disposed) accept(await invoke<View>("player_view"));
    }).catch(() => {
      if (!disposed) useAppStore.getState().pushToast("YouTube · Не удалось подключить плеер", "error");
    });
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      void unlisten.then((stop) => stop());
    };
  }, []);

  if (hidden || !view?.active || view.session === dismissed) return null;
  return createPortal(
    <Embed key={view.session} view={view} close={() => {
      dismiss(view.session);
      void report(view, "closed");
    }} />,
    document.body
  );
}

function Embed({ view, close }: { view: View; close: () => void }) {
  const en = useAppStore((s) => s.settings.language === "en");
  const frame = useRef<HTMLIFrameElement>(null);
  const initial = useRef(view);
  const latest = useRef(view);
  const applied = useRef<View | null>(null);
  const ready = useRef(false);
  const [error, setError] = useState("");
  const positionRef = useRef(view.position);
  const [hint, setHint] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [src, setSrc] = useState(() => embedUrl(view, location.origin));
  const send = (func: string, ...args: (string | number | boolean)[]) => {
    frame.current?.contentWindow?.postMessage(JSON.stringify({
      event: "command", func, args, id: initial.current.session, channel: "widget",
    }), YOUTUBE);
  };
  const retry = () => {
    setHint(false);
    setError("");
    void invoke<void>("player_toggle", { wantPlaying: true });
    const pos = positionRef.current;
    setSrc(embedUrl({ ...latest.current, position: pos }, location.origin));
    setAttempt((n) => n + 1);
  };

  useEffect(() => {
    document.body.classList.add("with-embed");
    return () => document.body.classList.remove("with-embed");
  }, []);

  useEffect(() => {
    latest.current = view;
    positionRef.current = view.position;
    if (error && view.play) {
      setError("");
      setSrc(embedUrl(view, location.origin));
      setAttempt((n) => n + 1);
    } else if (ready.current && !document.hidden) {
      applyView(view, applied.current, send);
      applied.current = view;
    }
  }, [view.revision]);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    let finished = false;
    let lastStatus: Status | null = null;
    let lastTime = 0;
    let position: number | null = null;
    let duration: number | null = null;
    let visible = false;
    let prompted = false;
    const push = (status: Status) => {
      if (finished) return;
      if (status !== "progress") {
        if (lastStatus === status) return;
        lastStatus = status;
        if (status === "ended") finished = true;
        if (status === "playing" || status === "paused") {
          setHint(false);
          if (applied.current) applied.current = { ...applied.current, play: status === "playing" };
        }
      }
      lastTime = performance.now();
      void report(latest.current, status, position, duration);
    };
    const fail = (code: number) => {
      if (finished) return;
      finished = true;
      ready.current = false;
      latest.current = { ...latest.current, play: false };
      void report(latest.current, "paused");
      const message = code === 101 || code === 150
        ? en ? "Embedding disabled for this track" : "Для трека закрыто встраивание"
        : code === 100 ? en ? "Track unavailable" : "Трек недоступен"
        : code === 153 ? en ? "YouTube couldn't verify the app" : "YouTube не смог проверить приложение"
        : en ? "YouTube failed to load" : "Не удалось загрузить YouTube";
      setError(message + (code ? " (" + code + ")" : ""));
    };
    const hello = () => {
      if (finished || ready.current || !visible || document.hidden) return;
      el.contentWindow?.postMessage(JSON.stringify({
        event: "listening", id: initial.current.session, channel: "widget",
      }), YOUTUBE);
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.intersectionRatio > 0.5;
      if (visible) hello();
      else if (ready.current) {
        send("pauseVideo");
        push("paused");
      }
    }, { threshold: [0, 0.5, 1] });
    observer.observe(el);
    const onMessage = (e: MessageEvent) => {
      if (finished || document.hidden || !visible) return;
      const msg = playerMessage(e, el.contentWindow);
      if (!msg) return;
      const info = msg.info;
      if (msg.event === "onError") return fail(Number(info) || 0);
      if (msg.event === "onAutoplayBlocked") {
        push("paused");
        setHint(true);
        return;
      }
      if (!ready.current && (msg.event === "onReady" || msg.event === "initialDelivery")) {
        ready.current = true;
        for (const event of ["onStateChange", "onError", "onAutoplayBlocked"]) send("addEventListener", event);
        const v = latest.current;
        applyView(v, null, send);
        if (v.seekId !== initial.current.seekId) {
          send("seekTo", v.position, true);
          if (!v.play) send("pauseVideo");
        }
        applied.current = v;
        return;
      }
      if (!ready.current) return;
      if (msg.event === "onStateChange") {
        const status = asStatus(info);
        if (status) push(status);
      } else if (msg.event === "infoDelivery" && info && typeof info === "object") {
        const data = info as Record<string, unknown>;
        const time = measure(data.currentTime);
        if (time !== null) position = positionRef.current = time;
        duration = measure(data.duration) || duration;
        const status = asStatus(data.playerState);
        if (status && status !== lastStatus) push(status);
        else if (time !== null && performance.now() - lastTime >= 450) push("progress");
      }
    };
    window.addEventListener("message", onMessage);
    el.addEventListener("load", hello);
    const pulse = window.setInterval(hello, 350);
    const timeout = window.setTimeout(() => {
      if (!ready.current) fail(0);
    }, 20000);
    const blocked = window.setInterval(() => {
      if (!finished && ready.current && !lastStatus && latest.current.play && !prompted) {
        prompted = true;
        push("paused");
        setHint(true);
      }
    }, 4500);
    return () => {
      finished = true;
      observer.disconnect();
      window.clearInterval(pulse);
      window.clearInterval(blocked);
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      el.removeEventListener("load", hello);
      ready.current = false;
      applied.current = null;
    };
  }, [attempt, error]);

  const open = () => {
    close();
    void openUrl("https://music.youtube.com/watch?v=" + encodeURIComponent(view.videoId));
  };
  return (
    <aside className="vs-embed" aria-label="YouTube">
      <div className="vs-video">
        {error ? <div className="vs-embed-error" role="alert">
          <strong>{error}</strong>
          <button onClick={retry}><RotateCw size={16} />{en ? "Try again" : "Повторить"}</button>
          <button onClick={open}>YouTube Music <ExternalLink size={16} /></button>
        </div> : (
          <iframe key={attempt} ref={frame} src={src} title="YouTube"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin" />
        )}
      </div>
      <div className="vs-embed-tools">
        <span aria-live="polite">{hint ? (en ? "Press play in the video" : "Нажми ▶ в видео") : "YouTube"}</span>
        <button onClick={open} title="YouTube Music" aria-label="YouTube Music"><ExternalLink size={17} /></button>
        <button onClick={close} title={en ? "Stop and close" : "Остановить и закрыть"} aria-label={en ? "Stop and close" : "Остановить и закрыть"}><X size={20} /></button>
      </div>
    </aside>
  );
}
