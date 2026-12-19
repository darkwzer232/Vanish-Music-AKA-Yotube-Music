import React, { useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import { X, RotateCcw, SlidersHorizontal, Shield } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useProgressStore } from "../store/useProgressStore";
import { ScrubBar } from "./ScrubBar";
import type { EqualizerConfig } from "../types/music";
import { useT } from "../i18n/translations";

const FREQ_LABELS = ["32", "64", "125", "250", "500", "1K", "2K", "4K", "8K", "16K"];

interface EqPreset {
  id: string;
  labelRu: string;
  labelEn: string;
  bands: number[];
  bassBoost?: number;
  preamp?: number;
}

const EQ_PRESETS: EqPreset[] = [
  { id: "flat", labelRu: "Ровный", labelEn: "Flat", bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bassBoost: 0, preamp: 0 },
  { id: "bass", labelRu: "Бас+", labelEn: "Bass Boost", bands: [6.5, 5.5, 4, 2, 0.5, 0, 0.5, 1.5, 2, 2.5], bassBoost: 35, preamp: -1 },
  { id: "electronic", labelRu: "Электро", labelEn: "Electronic", bands: [4.5, 4, 1.5, 0, -1.5, 1, 2, 3.5, 4.5, 4], bassBoost: 20, preamp: 0 },
  { id: "rock", labelRu: "Рок", labelEn: "Rock", bands: [4, 3, 1.5, -1, -1.5, 0.5, 2.5, 3.5, 4, 3.5], bassBoost: 10, preamp: 0 },
  { id: "pop", labelRu: "Поп", labelEn: "Pop", bands: [-1, 1.5, 3.5, 4, 2.5, 0, -1, -0.5, 1.5, 2.5], bassBoost: 5, preamp: 0 },
  { id: "vocal", labelRu: "Вокал", labelEn: "Vocal", bands: [-2.5, -2, -1, 1.5, 3.5, 4, 3.5, 2, 0.5, -1], bassBoost: 0, preamp: 0.5 },
  { id: "acoustic", labelRu: "Акустика", labelEn: "Acoustic", bands: [3, 2.5, 1.5, 0.5, 1.5, 1.5, 2.5, 3, 2.5, 1.5], bassBoost: 0, preamp: 0 },
  { id: "night", labelRu: "Ночь", labelEn: "Late Night", bands: [3.5, 2.5, 1, 0, -1, -1, 0, 1, -2, -3.5], bassBoost: 15, preamp: -1.5 },
];

function buildSmoothCurvePath(bands: number[], width: number, height: number): {
  line: string;
  area: string;
  points: { x: number; y: number }[];
} {
  const padX = 18;
  const padY = 12;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const points = bands.map((db, i) => {
    const x = padX + (i / (bands.length - 1)) * innerW;
    const norm = (12 - Math.max(-12, Math.min(12, db))) / 24;
    const y = padY + norm * innerH;
    return { x, y };
  });

  if (points.length < 2) return { line: "", area: "", points };

  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }

  const midY = height / 2;
  const area = `${d} L ${points[points.length - 1].x.toFixed(1)} ${midY} L ${points[0].x.toFixed(1)} ${midY} Z`;
  return { line: d, area, points };
}

interface VerticalFaderProps {
  label: string;
  value: number;
  disabled: boolean;
  onChange: (val: number) => void;
}

const VerticalFader: React.FC<VerticalFaderProps> = ({ label, value, disabled, onChange }) => {
  const t = useT(useAppStore((s) => s.settings.language));
  const railRef = useRef<HTMLDivElement | null>(null);

  const updateFromClientY = (clientY: number) => {
    const el = railRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(rect.height, 1)));
    const db = Math.round((12 - ratio * 24) * 2) / 2; // 0.5 dB steps
    if (db !== value) onChange(db); // pointermove fires constantly; skip no-op updates
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromClientY(e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1) return;
    updateFromClientY(e.clientY);
  };

  const pctFromTop = ((12 - value) / 24) * 100;
  const fillTop = value >= 0 ? pctFromTop : 50;
  const fillHeight = Math.abs(value) / 24 * 100;

  return (
    <div className={`eq-band ${disabled ? "disabled" : ""}`}>
      <span className="eq-db-val">
        {value > 0 ? `+${value}` : value === 0 ? "0" : value}
      </span>
      <div
        ref={railRef}
        className="eq-fader-track"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onDoubleClick={() => onChange(0)}
        onKeyDown={(e) => {
          const clamp = (v: number) => Math.max(-12, Math.min(12, v));
          let next: number | null = null;
          if (e.key === "ArrowUp" || e.key === "ArrowRight") next = value + 0.5;
          else if (e.key === "ArrowDown" || e.key === "ArrowLeft") next = value - 0.5;
          else if (e.key === "PageUp") next = value + 3;
          else if (e.key === "PageDown") next = value - 3;
          else if (e.key === "Home") next = 12;
          else if (e.key === "End") next = -12;
          else if (e.key === "0" || e.key === "Delete" || e.key === "Backspace") next = 0;
          if (next === null) return;
          e.preventDefault();
          e.stopPropagation();
          const v = clamp(next);
          if (v !== value) onChange(v);
        }}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={`${label} Hz`}
        aria-orientation="vertical"
        aria-valuemin={-12}
        aria-valuemax={12}
        aria-valuenow={value}
        aria-valuetext={`${value > 0 ? "+" : ""}${value} dB`}
        aria-disabled={disabled}
        title={t.tipEqResetBand}
      >
        <div className="eq-fader-rail">
          <div className="eq-zero-tick" />
          <div
            className="eq-fader-fill"
            style={{ top: `${fillTop}%`, height: `${fillHeight}%` }}
          />
          <div className="eq-fader-thumb" style={{ top: `${pctFromTop}%` }} />
        </div>
      </div>
      <span className="eq-freq-label">{label}</span>
    </div>
  );
};

/**
 * The live spectrum bars. Their own component so only they re-render on each playback tick,
 * and only while the panel is open (the panel used to subscribe even when closed).
 */
const LiveSpectrumBars: React.FC = () => {
  const spectrum = useProgressStore((s) => s.spectrum);
  const isPlaying = useProgressStore((s) => s.isPlaying);
  return (
    <div className="eq-live-bars" aria-hidden="true">
      {(spectrum.length ? spectrum : [0.2, 0.3, 0.25, 0.35, 0.2]).map((v, i) => (
        <span
          key={i}
          style={{
            height: `${isPlaying ? Math.max(10, Math.round(v * 76)) : 8}%`,
          }}
        />
      ))}
    </div>
  );
};

export const EqualizerPanel: React.FC = () => {
  const { eqOpen, setEqOpen, settings, updateEqualizer } = useAppStore(
    useShallow((s) => ({
      eqOpen: s.eqOpen,
      setEqOpen: s.setEqOpen,
      settings: s.settings,
      updateEqualizer: s.updateEqualizer,
    }))
  );
  const isEn = settings.language === "en";
  const t = useT(settings.language);
  const eq: EqualizerConfig = settings.equalizer || {
    enabled: false,
    preset: "flat",
    preamp: 0,
    bassBoost: 0,
    limiter: true,
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };

  const setField = (patch: Partial<EqualizerConfig>) => {
    void updateEqualizer({ ...eq, ...patch });
  };

  const setBand = (index: number, db: number) => {
    const nextBands = [...eq.bands];
    nextBands[index] = db;
    void updateEqualizer({
      ...eq,
      enabled: true,
      preset: "custom",
      bands: nextBands,
    });
  };

  const applyPreset = (preset: EqPreset) => {
    void updateEqualizer({
      ...eq,
      enabled: preset.id === "flat" ? eq.enabled : true,
      preset: preset.id,
      bands: [...preset.bands],
      bassBoost: preset.bassBoost ?? eq.bassBoost,
      preamp: preset.preamp ?? 0,
    });
  };

  const resetFlat = () => {
    void updateEqualizer({
      ...eq,
      preset: "flat",
      preamp: 0,
      bassBoost: 0,
      bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    });
  };

  const svgW = 500;
  const svgH = 88;
  const effectiveBands = eq.enabled ? eq.bands : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const { line, area, points } = buildSmoothCurvePath(effectiveBands, svgW, svgH);

  return (
    <AnimatePresence>
      {eqOpen && (
        <motion.aside
          className="eq-panel"
          initial={{ opacity: 0, y: 18, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 16, scale: 0.97 }}
          transition={{ type: "spring", stiffness: 420, damping: 34 }}
        >
          {/* Header */}
          <div className="eq-head">
            <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
              <SlidersHorizontal size={15} style={{ color: "var(--accent)" }} />
              <span style={{ fontSize: 14.5, fontWeight: 800 }}>
                {isEn ? "10-Band Equalizer" : "Эквалайзер · 10 полос"}
              </span>
              {eq.preset === "custom" && eq.enabled && (
                <span className="eq-badge">{isEn ? "Custom" : "Свой"}</span>
              )}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                onClick={resetFlat}
                title={t.tipEqReset}
              >
                <RotateCcw size={13} />
              </button>
              <button
                type="button"
                className={`switch ${eq.enabled ? "on" : ""}`}
                onClick={() => setField({ enabled: !eq.enabled })}
                title={eq.enabled ? t.tipEqDisable : t.tipEqEnable}
              >
                <span className="switch-knob" />
              </button>
              <button
                className="icon-btn"
                style={{ width: 28, height: 28 }}
                onClick={() => setEqOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
          </div>

          {/* Presets */}
          <div className="eq-presets">
            {EQ_PRESETS.map((p) => {
              const active = eq.preset === p.id;
              return (
                <button
                  key={p.id}
                  className={`eq-preset-chip ${active ? "active" : ""}`}
                  onClick={() => applyPreset(p)}
                >
                  {isEn ? p.labelEn : p.labelRu}
                </button>
              );
            })}
          </div>

          {/* Live Frequency Response Curve + Subtle Real-Time Spectrum */}
          <div className="eq-curve-box">
            <LiveSpectrumBars />
            <svg viewBox={`0 0 ${svgW} ${svgH}`} className="eq-svg" preserveAspectRatio="none">
              <defs>
                <linearGradient id="eqFillGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.34" />
                  <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.02" />
                </linearGradient>
              </defs>
              <line
                x1="14"
                y1={svgH / 2}
                x2={svgW - 14}
                y2={svgH / 2}
                stroke="rgba(255,255,255,0.1)"
                strokeDasharray="3 4"
                strokeWidth="1"
              />
              {area && <path d={area} fill="url(#eqFillGrad)" />}
              {line && (
                <path
                  d={line}
                  fill="none"
                  stroke={eq.enabled ? "var(--accent)" : "rgba(255,255,255,0.28)"}
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
              )}
              {points.map((pt, idx) => (
                <circle
                  key={idx}
                  cx={pt.x}
                  cy={pt.y}
                  r={eq.enabled ? 3 : 2}
                  fill={eq.enabled ? "#ffffff" : "rgba(255,255,255,0.3)"}
                />
              ))}
            </svg>
          </div>

          {/* 10 Vertical Band Faders */}
          <div className="eq-faders-grid">
            {FREQ_LABELS.map((freq, idx) => (
              <VerticalFader
                key={freq}
                label={freq}
                value={eq.bands[idx] ?? 0}
                disabled={!eq.enabled}
                onChange={(val) => setBand(idx, val)}
              />
            ))}
          </div>

          {/* Bottom Controls: Preamp, Bass Boost, Anti-Clip Limiter */}
          <div className="eq-footer">
            <div className="eq-macro-ctrl">
              <div className="eq-macro-head">
                <span>Preamp</span>
                <span className="eq-macro-val">
                  {eq.preamp > 0 ? `+${eq.preamp}` : eq.preamp} dB
                </span>
              </div>
              <ScrubBar
                value={eq.preamp + 12}
                max={24}
                onChange={(v) =>
                  setField({ enabled: true, preamp: Math.round((v - 12) * 2) / 2 })
                }
              />
            </div>

            <div className="eq-macro-ctrl">
              <div className="eq-macro-head">
                <span>Bass Boost</span>
                <span className="eq-macro-val">{Math.round(eq.bassBoost)}%</span>
              </div>
              <ScrubBar
                value={eq.bassBoost}
                max={100}
                onChange={(v) => setField({ enabled: true, bassBoost: Math.round(v) })}
              />
            </div>

            <button
              className={`chrome-pill ${eq.limiter && eq.enabled ? "on" : ""}`}
              style={{ height: 30, fontSize: 11.5 }}
              onClick={() => setField({ limiter: !eq.limiter })}
              title={
                isEn
                  ? "Dynamics compressor limiter prevents distortion on heavy bass"
                  : "Мягкий лимитер защищает звук от хрипа и перегрузки на сильном басе"
              }
            >
              <Shield size={12} />
              <span>{isEn ? "Limiter" : "Лимитер"}</span>
            </button>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
};
