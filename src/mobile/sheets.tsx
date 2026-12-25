import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  Disc3,
  FolderPlus,
  Heart,
  Link2,
  ListEnd,
  ListPlus,
  ListX,
  Radio,
  Mic,
  Share2,
  RotateCcw,
  User,
  X,
} from "lucide-react";
import { knownOriginal } from "../lib/originals";
import { useAppStore } from "../store/useAppStore";
import type { AppSettings, Track } from "../types/music";
import { BottomSheet, SheetItem } from "./BottomSheet";
import { Img, useIncremental } from "./components";
import { useStrings } from "./strings";

/** Keeps the last non-null value so a closing sheet can still render while it slides out. */
function useLatest<T>(value: T | null | undefined): T | null {
  const ref = useRef<T | null>(value ?? null);
  if (value) ref.current = value;
  return ref.current;
}

const trackUrl = (t: Track) => `https://music.youtube.com/watch?v=${t.id}`;

/** Replaces the desktop right-click menu: opened by long-press or ⋮ (store.contextMenu). */
export const TrackActionsSheet: React.FC = () => {
  const { t, m } = useStrings();
  const menu = useAppStore((s) => s.contextMenu);
  const close = useAppStore((s) => s.closeContextMenu);
  const library = useAppStore((s) => s.library);
  const activeTab = useAppStore((s) => s.activeTab);
  const collection = useAppStore((s) => s.activeCollection);
  const st = useAppStore.getState;
  const track = useLatest(menu?.track);
  const [pickPlaylist, setPickPlaylist] = useState(false);

  useEffect(() => {
    if (menu) setPickPlaylist(false);
  }, [menu]);

  if (!track) return null;
  const isFav = library.favorites.some((f) => f.id === track.id);
  const localPlaylists = library.playlists.filter((p) => !p.isYtmSynced);
  const inLocalPlaylist =
    activeTab === "collection" && collection
      ? library.playlists.find((p) => p.id === collection.id && !p.isYtmSynced && p.tracks.some((x) => x.id === track.id))
      : undefined;

  const run = (fn: () => void) => () => {
    fn();
    close();
  };

  const share = async () => {
    const url = trackUrl(track);
    const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
    if (nav.share) {
      try {
        await nav.share({ title: `${track.title} — ${track.artist}`, url });
        return;
      } catch {
        /* cancelled or unsupported: fall back to copying */
      }
    }
    try {
      await navigator.clipboard?.writeText(url);
      st().pushToast(m.linkCopied);
    } catch {
      st().pushToast(url);
    }
  };

  return (
    <BottomSheet
      open={!!menu}
      onClose={close}
      header={
        <div className="m-sheet-track">
          <Img src={track.thumbnail} size={96} className="m-row-art" />
          <div className="m-row-text">
            <div className="m-row-title">{track.title}</div>
            <div className="m-row-sub">{track.artist}</div>
          </div>
        </div>
      }
    >
      {pickPlaylist ? (
        <>
          {localPlaylists.map((pl) => (
            <SheetItem
              key={pl.id}
              icon={<FolderPlus size={20} />}
              label={pl.name}
              onClick={run(() => void st().addToPlaylist(pl.id, track))}
            />
          ))}
        </>
      ) : (
        <>
          <SheetItem icon={<ListPlus size={20} />} label={t.playNext} onClick={run(() => st().addToQueue(track, true))} />
          <SheetItem icon={<ListEnd size={20} />} label={t.addToQueue} onClick={run(() => st().addToQueue(track, false))} />
          <SheetItem icon={<Radio size={20} />} label={t.startRadio} onClick={run(() => void st().startRadioFromTrack(track))} />
          <SheetItem
            icon={<Mic size={20} />}
            label={knownOriginal(track.id, st().settings.uncensored !== false) ? t.regularVersion : t.findUncensored}
            onClick={run(() => void st().toggleOriginal(track))}
          />
          <SheetItem
            icon={<Heart size={20} fill={isFav ? "currentColor" : "none"} />}
            label={isFav ? t.removeFavorite : t.toggleFavorite}
            active={isFav}
            onClick={run(() => void st().toggleFavorite(track))}
          />
          {localPlaylists.length > 0 && (
            <SheetItem
              icon={<FolderPlus size={20} />}
              label={t.addToPlaylist}
              trailing={<ChevronRight size={18} className="m-muted" />}
              onClick={() => setPickPlaylist(true)}
            />
          )}
          {inLocalPlaylist && (
            <SheetItem
              icon={<ListX size={20} />}
              label={m.removeFromPlaylist}
              onClick={run(() => void st().removeFromPlaylist(inLocalPlaylist.id, track.id))}
            />
          )}
          {track.artistId && (
            <SheetItem
              icon={<User size={20} />}
              label={t.goToArtist}
              onClick={run(() => void st().openCollection(track.artistId!, "artist"))}
            />
          )}
          {track.albumId && (
            <SheetItem
              icon={<Disc3 size={20} />}
              label={track.album || m.albums}
              onClick={run(() => void st().openCollection(track.albumId!, "album"))}
            />
          )}
          <SheetItem icon={<Share2 size={20} />} label={m.share} onClick={run(() => void share())} />
          <SheetItem
            icon={<Link2 size={20} />}
            label={t.copyLink}
            onClick={run(() => {
              void navigator.clipboard
                ?.writeText(trackUrl(track))
                .then(() => st().pushToast(m.linkCopied))
                .catch(() => st().pushToast(trackUrl(track)));
            })}
          />
        </>
      )}
    </BottomSheet>
  );
};

export const QueueSheet: React.FC = () => {
  const { t, m } = useStrings();
  const open = useAppStore((s) => s.queueOpen);
  const queue = useAppStore((s) => s.queue);
  const queueIndex = useAppStore((s) => s.queueIndex);
  const st = useAppStore.getState;
  const [count, sentinel] = useIncremental(queue.length, 60);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => {
      listRef.current?.querySelector(".m-row.current")?.scrollIntoView({ block: "center" });
    }, 260);
    return () => window.clearTimeout(id);
  }, [open]);

  return (
    <BottomSheet
      open={open}
      onClose={() => st().setQueueOpen(false)}
      tall
      title={
        <div className="m-sheet-title-row">
          <span>{m.queueShort}</span>
          {queue.length > 1 && (
            <button className="m-text-btn" onClick={() => st().clearQueue()}>
              {t.clearQueue}
            </button>
          )}
        </div>
      }
    >
      {queue.length === 0 ? (
        <div className="m-empty">{t.queueEmpty}</div>
      ) : (
        <div ref={listRef}>
          {queue.slice(0, Math.max(count, queueIndex + 20)).map((track, idx) => (
            <div
              key={`${track.id}_${idx}`}
              className={`m-row ${idx === queueIndex ? "current" : ""} ${idx < queueIndex ? "past" : ""}`}
              role="button"
              tabIndex={0}
              onClick={() => void st().playTrack(track, queue, 0, { queueIndexHint: idx })}
              onContextMenu={(e) => {
                e.preventDefault();
                st().openContextMenu(0, 0, track);
              }}
            >
              <Img src={track.thumbnail} size={96} className="m-row-art" />
              <div className="m-row-text">
                <div className="m-row-title">{track.title}</div>
                <div className="m-row-sub">{track.artist}</div>
              </div>
              {idx !== queueIndex && (
                <button
                  className="m-icon-btn m-row-more"
                  aria-label="Remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    st().removeFromQueue(idx);
                  }}
                >
                  <X size={18} />
                </button>
              )}
            </div>
          ))}
          {sentinel}
        </div>
      )}
    </BottomSheet>
  );
};

export const SleepSheet: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { t, m } = useStrings();
  const endMs = useAppStore((s) => s.sleepTimerEndMs);
  const atEnd = useAppStore((s) => s.sleepAtTrackEnd);
  const setSleepTimer = useAppStore((s) => s.setSleepTimer);
  const [, force] = useState(0);

  // Remaining-time label: refresh twice a minute while the sheet is open.
  useEffect(() => {
    if (!open || !endMs) return;
    const id = window.setInterval(() => force((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, [open, endMs]);

  const left = endMs ? Math.max(0, Math.ceil((endMs - Date.now()) / 60_000)) : 0;
  const options: { label: string; val: number | "end" | null }[] = [
    { label: t.sleepOff, val: null },
    { label: `15 ${t.minutesShort}`, val: 15 },
    { label: `30 ${t.minutesShort}`, val: 30 },
    { label: `45 ${t.minutesShort}`, val: 45 },
    { label: `60 ${t.minutesShort}`, val: 60 },
    { label: t.sleepEndOfTrack, val: "end" },
  ];
  const isActive = (v: number | "end" | null) =>
    v === null ? !endMs && !atEnd : v === "end" ? atEnd : false;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={t.sleepTimer}
      header={
        endMs ? (
          <div className="m-sheet-note">
            {m.sleepLeft}: {left} {t.minutesShort}
          </div>
        ) : null
      }
    >
      {options.map((o) => (
        <SheetItem
          key={String(o.val)}
          label={o.label}
          active={isActive(o.val)}
          trailing={isActive(o.val) ? <Check size={18} /> : null}
          onClick={() => {
            setSleepTimer(o.val);
            onClose();
          }}
        />
      ))}
    </BottomSheet>
  );
};

const FREQ_LABELS = ["32", "64", "125", "250", "500", "1K", "2K", "4K", "8K", "16K"];
const EQ_PRESETS: { id: string; ru: string; en: string; bands: number[]; bassBoost: number; preamp: number }[] = [
  { id: "flat", ru: "Ровный", en: "Flat", bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bassBoost: 0, preamp: 0 },
  { id: "bass", ru: "Бас+", en: "Bass Boost", bands: [6.5, 5.5, 4, 2, 0.5, 0, 0.5, 1.5, 2, 2.5], bassBoost: 35, preamp: -1 },
  { id: "electronic", ru: "Электро", en: "Electronic", bands: [4.5, 4, 1.5, 0, -1.5, 1, 2, 3.5, 4.5, 4], bassBoost: 20, preamp: 0 },
  { id: "rock", ru: "Рок", en: "Rock", bands: [4, 3, 1.5, -1, -1.5, 0.5, 2.5, 3.5, 4, 3.5], bassBoost: 10, preamp: 0 },
  { id: "pop", ru: "Поп", en: "Pop", bands: [-1, 1.5, 3.5, 4, 2.5, 0, -1, -0.5, 1.5, 2.5], bassBoost: 5, preamp: 0 },
  { id: "vocal", ru: "Вокал", en: "Vocal", bands: [-2.5, -2, -1, 1.5, 3.5, 4, 3.5, 2, 0.5, -1], bassBoost: 0, preamp: 0.5 },
  { id: "acoustic", ru: "Акустика", en: "Acoustic", bands: [3, 2.5, 1.5, 0.5, 1.5, 1.5, 2.5, 3, 2.5, 1.5], bassBoost: 0, preamp: 0 },
  { id: "night", ru: "Ночь", en: "Late Night", bands: [3.5, 2.5, 1, 0, -1, -1, 0, 1, -2, -3.5], bassBoost: 15, preamp: -1.5 },
];

export const EqSheet: React.FC = () => {
  const { t, m, isEn } = useStrings();
  const open = useAppStore((s) => s.eqOpen);
  const eq = useAppStore((s) => s.settings.equalizer);
  const st = useAppStore.getState;
  const set = (next: Partial<AppSettings["equalizer"]>) => void st().updateEqualizer({ ...eq, ...next });

  return (
    <BottomSheet
      open={open}
      onClose={() => st().setEqOpen(false)}
      tall
      title={
        <div className="m-sheet-title-row">
          <span>{m.eqTitle}</span>
          <label className="m-switch">
            <input
              type="checkbox"
              checked={eq.enabled}
              onChange={(e) => set({ enabled: e.target.checked })}
              aria-label={m.eqEnabled}
            />
            <span />
          </label>
        </div>
      }
    >
      <div className={`m-eq ${eq.enabled ? "" : "off"}`}>
        <div className="m-eq-label">{m.presets}</div>
        <div className="m-hscroll chips">
          {EQ_PRESETS.map((p) => (
            <button
              key={p.id}
              className={`m-chip ${eq.preset === p.id ? "active" : ""}`}
              onClick={() =>
                set({ preset: p.id, bands: [...p.bands], bassBoost: p.bassBoost, preamp: p.preamp, enabled: true })
              }
            >
              {isEn ? p.en : p.ru}
            </button>
          ))}
        </div>

        {eq.bands.map((db, i) => (
          <EqSlider
            key={i}
            label={`${FREQ_LABELS[i] ?? i} Hz`}
            value={db}
            min={-12}
            max={12}
            step={0.5}
            unit="dB"
            onChange={(v) => {
              const bands = [...eq.bands];
              bands[i] = v;
              set({ bands, preset: "custom" });
            }}
          />
        ))}
        <EqSlider label={m.preamp} value={eq.preamp} min={-12} max={12} step={0.5} unit="dB" onChange={(v) => set({ preamp: v })} />
        <EqSlider label={m.bassBoost} value={eq.bassBoost} min={0} max={100} step={1} unit="%" onChange={(v) => set({ bassBoost: v })} />
        <button
          className="m-text-btn"
          onClick={() => set({ preset: "flat", bands: Array(eq.bands.length || 10).fill(0), preamp: 0, bassBoost: 0 })}
        >
          <RotateCcw size={16} /> {t.tipEqReset}
        </button>
      </div>
    </BottomSheet>
  );
};

const EqSlider: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step, unit, onChange }) => (
  <label className="m-eq-row">
    <span className="m-eq-name">{label}</span>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    />
    <span className="m-eq-val">
      {value > 0 && unit === "dB" ? "+" : ""}
      {value}
      {unit === "%" ? "%" : ""}
    </span>
  </label>
);
