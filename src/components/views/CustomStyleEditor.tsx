import { useEffect, useRef, useState } from "react";
import { Check, ClipboardPaste, Copy, RotateCcw } from "lucide-react";
import {
  DEFAULT_CUSTOM,
  THEMES,
  cleanCustom,
  customVars,
  decodeStyle,
  encodeStyle,
  type BaseTheme,
  type CustomTheme,
} from "../../lib/themes";

interface Props {
  value: CustomTheme | undefined;
  isEn: boolean;
  onChange: (next: CustomTheme) => void;
}

/** The user's own style: base world, three colours, corners, glass, wallpaper, and a code
 *  to share it. Changes show at once and are saved 300 ms after the last one. */
export function CustomStyleEditor({ value, isEn, onChange }: Props) {
  const [t, setT] = useState<CustomTheme>(() => cleanCustom(value));
  const [code, setCode] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => setT(cleanCustom(value)), [value]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const update = (patch: Partial<CustomTheme>) => {
    const next = cleanCustom({ ...t, ...patch });
    setT(next);
    // Live preview without a disk write per slider step.
    const root = document.documentElement;
    root.setAttribute("data-theme", next.base);
    root.setAttribute("data-corners", next.corners);
    for (const [k, v] of Object.entries(customVars(next))) root.style.setProperty(k, v);
    if (timer.current) clearTimeout(timer.current);
    timer.current = window.setTimeout(() => onChange(next), 300);
  };

  const flash = (text: string) => {
    setNote(text);
    setTimeout(() => setNote(null), 2000);
  };

  const L = isEn
    ? { base: "Base", bg: "Background", surface: "Panels", text: "Text", corners: "Corners", blur: "Glass blur", wall: "Wallpaper (https link)", dim: "Wallpaper dimming", copy: "Copy style code", paste: "Apply code", reset: "Reset", round: "Round", soft: "Soft", square: "Square", bad: "Not a style code", ok: "Copied", applied: "Style applied" }
    : { base: "Основа", bg: "Фон", surface: "Панели", text: "Текст", corners: "Углы", blur: "Размытие стекла", wall: "Обои (ссылка https)", dim: "Затемнение обоев", copy: "Скопировать код стиля", paste: "Применить код", reset: "Сбросить", round: "Круглые", soft: "Мягкие", square: "Прямые", bad: "Это не код стиля", ok: "Скопировано", applied: "Стиль применён" };

  return (
    <div className="custom-style">
      <div className="setting-row">
        <span className="setting-label">{L.base}</span>
        <select className="field-select" value={t.base} onChange={(e) => update({ base: e.target.value as BaseTheme })}>
          {THEMES.map((th) => (
            <option key={th.id} value={th.id}>
              {th.name}
            </option>
          ))}
        </select>
      </div>

      <div className="custom-colors">
        {(
          [
            ["bg", L.bg],
            ["surface", L.surface],
            ["text", L.text],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="custom-color">
            <input type="color" value={t[key]} onChange={(e) => update({ [key]: e.target.value })} />
            <span>{label}</span>
            <span className="custom-hex">{t[key]}</span>
          </label>
        ))}
      </div>

      <div className="setting-row">
        <span className="setting-label">{L.corners}</span>
        <div className="seg-tabs custom-seg">
          {(["round", "soft", "square"] as const).map((c) => (
            <button key={c} className={`seg-tab ${t.corners === c ? "active" : ""}`} onClick={() => update({ corners: c })}>
              {L[c]}
            </button>
          ))}
        </div>
      </div>

      {t.base === "liquid-glass" && (
        <div className="setting-row">
          <span className="setting-label">{L.blur}</span>
          <span className="custom-range">
            <input type="range" min={0} max={40} step={2} value={t.blur} onChange={(e) => update({ blur: Number(e.target.value) })} />
            <span className="custom-num">{t.blur}px</span>
          </span>
        </div>
      )}

      <div className="setting-row">
        <span className="setting-label">{L.wall}</span>
        <input
          className="field-input custom-wall"
          placeholder="https://…/image.jpg"
          defaultValue={t.wallpaper}
          key={t.wallpaper}
          onBlur={(e) => update({ wallpaper: e.target.value.trim() })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      </div>

      {t.wallpaper && (
        <div className="setting-row">
          <span className="setting-label">{L.dim}</span>
          <span className="custom-range">
            <input type="range" min={0} max={0.9} step={0.05} value={t.dim} onChange={(e) => update({ dim: Number(e.target.value) })} />
            <span className="custom-num">{Math.round(t.dim * 100)}%</span>
          </span>
        </div>
      )}

      <div className="custom-share">
        <button
          className="btn-ghost"
          onClick={() => void navigator.clipboard.writeText(encodeStyle(t)).then(() => flash(L.ok), () => flash(encodeStyle(t)))}
        >
          <Copy size={14} /> {L.copy}
        </button>
        <input className="field-input custom-code" placeholder="VS1:…" value={code} onChange={(e) => setCode(e.target.value)} />
        <button
          className="btn-ghost"
          disabled={!code.trim()}
          onClick={() => {
            const got = decodeStyle(code);
            if (!got) return flash(L.bad);
            setCode("");
            update(got);
            flash(L.applied);
          }}
        >
          <ClipboardPaste size={14} /> {L.paste}
        </button>
        <button className="btn-ghost" onClick={() => update(DEFAULT_CUSTOM)}>
          <RotateCcw size={14} /> {L.reset}
        </button>
        {note && (
          <span className="custom-note">
            <Check size={14} /> {note}
          </span>
        )}
      </div>
    </div>
  );
}
