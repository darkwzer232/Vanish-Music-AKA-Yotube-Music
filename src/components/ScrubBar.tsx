import React, { useEffect, useRef, useState } from "react";
import { pokePulse } from "../lib/pulse";
import { LiveLine } from "./Live";
import { formatTime } from "../lib/format";

interface ScrubBarProps {
  value: number;
  max: number;
  onChange: (nextValue: number) => void;
  onCommit?: (finalValue: number) => void;
  onDragStateChange?: (dragging: boolean) => void;
  showTimeTooltip?: boolean;
  height?: number;
  className?: string;
  /** Keyboard step for Arrow keys (PageUp/PageDown = 4x) */
  step?: number;
  ariaLabel?: string;
  formatValue?: (value: number) => string;
  /** The fill element, for callers that animate it directly (the seek line's clock). */
  fillRef?: React.RefObject<HTMLDivElement | null>;
  /** Draw the rail as the living line that moves with the music. */
  live?: boolean;
}

export const ScrubBar: React.FC<ScrubBarProps> = ({
  value,
  max,
  onChange,
  onCommit,
  onDragStateChange,
  showTimeTooltip = false,
  className = "",
  step,
  ariaLabel,
  formatValue,
  fillRef,
  live = false,
}) => {
  const ownFill = useRef<HTMLDivElement | null>(null);
  const fill = fillRef ?? ownFill;
  // The fill width is the one position both React and the seek clock write.
  const fraction = () => parseFloat(fill.current?.style.width || "0") / 100;
  // A drag or a seek while paused: no clock runs, so ask for one drawing.
  useEffect(() => {
    if (live) pokePulse();
  }, [live, value, max]);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const latestValRef = useRef(value);
  const [dragging, setDragging] = useState(false);
  const [hoverPct, setHoverPct] = useState<number | null>(null);

  const safeMax = Math.max(max, 0.0001);
  const clampedPct = Math.max(0, Math.min(100, (value / safeMax) * 100));

  const calcFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return { pct: 0, val: 0 };
    const rect = el.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(rect.width, 1)));
    return { pct: pct * 100, val: pct * safeMax };
  };

  const finishDrag = (commit: boolean, el?: HTMLDivElement, pointerId?: number) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    onDragStateChange?.(false);
    if (el && pointerId !== undefined) {
      try {
        el.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
    }
    if (commit && onCommit) {
      onCommit(latestValRef.current);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    draggingRef.current = true;
    setDragging(true);
    onDragStateChange?.(true);
    const { pct, val } = calcFromClientX(e.clientX);
    latestValRef.current = val;
    setHoverPct(pct);
    onChange(val);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const { pct, val } = calcFromClientX(e.clientX);
    setHoverPct(pct);
    if (draggingRef.current) {
      latestValRef.current = val;
      onChange(val);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const { val } = calcFromClientX(e.clientX);
    latestValRef.current = val;
    finishDrag(true, e.currentTarget, e.pointerId);
  };

  const active = dragging || hoverPct !== null;

  // Keyboard support for role="slider" (it was focusable but did nothing).
  // stopPropagation keeps the global Arrow-key seek shortcut from firing twice.
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const unit = step ?? safeMax / 50;
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = value + unit;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = value - unit;
    else if (e.key === "PageUp") next = value + unit * 4;
    else if (e.key === "PageDown") next = value - unit * 4;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = safeMax;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    const clamped = Math.max(0, Math.min(safeMax, next));
    onChange(clamped);
    onCommit?.(clamped);
  };

  return (
    <div
      ref={trackRef}
      className={`scrub-wrap ${live ? "live" : ""} ${active ? "active" : ""} ${dragging ? "dragging" : ""} ${className}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={(e) => finishDrag(true, e.currentTarget, e.pointerId)}
      onLostPointerCapture={() => finishDrag(true)}
      onPointerLeave={() => {
        if (!draggingRef.current) setHoverPct(null);
      }}
      onKeyDown={handleKeyDown}
      role="slider"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={Math.round(safeMax)}
      aria-valuenow={Math.round(value)}
      aria-valuetext={formatValue ? formatValue(value) : undefined}
      tabIndex={0}
    >
      {showTimeTooltip && hoverPct !== null && max > 1 && (
        <div
          className="scrub-tooltip"
          style={{ left: `${Math.max(5, Math.min(95, hoverPct))}%` }}
        >
          {formatTime((hoverPct / 100) * safeMax)}
        </div>
      )}
      {live && <LiveLine fraction={fraction} />}
      <div className="scrub-rail">
        {hoverPct !== null && (
          <div className="scrub-preview" style={{ width: `${hoverPct}%` }} />
        )}
        <div className="scrub-fill" ref={fill} style={{ width: `${clampedPct}%` }}>
          <div className="scrub-thumb" />
        </div>
      </div>
    </div>
  );
};
