import React, { useRef, useState } from "react";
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
}

export const ScrubBar: React.FC<ScrubBarProps> = ({
  value,
  max,
  onChange,
  onCommit,
  onDragStateChange,
  showTimeTooltip = false,
  className = "",
}) => {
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

  return (
    <div
      ref={trackRef}
      className={`scrub-wrap ${active ? "active" : ""} ${dragging ? "dragging" : ""} ${className}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={(e) => finishDrag(true, e.currentTarget, e.pointerId)}
      onLostPointerCapture={() => finishDrag(true)}
      onPointerLeave={() => {
        if (!draggingRef.current) setHoverPct(null);
      }}
      role="slider"
      aria-valuemin={0}
      aria-valuemax={Math.round(safeMax)}
      aria-valuenow={Math.round(value)}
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
      <div className="scrub-rail">
        {hoverPct !== null && (
          <div className="scrub-preview" style={{ width: `${hoverPct}%` }} />
        )}
        <div className="scrub-fill" style={{ width: `${clampedPct}%` }}>
          <div className="scrub-thumb" />
        </div>
      </div>
    </div>
  );
};
