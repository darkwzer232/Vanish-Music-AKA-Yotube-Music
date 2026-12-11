import React, { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { X, GripVertical, Trash2, Play, ListMusic } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useShallow } from "zustand/react/shallow";
import { useT } from "../i18n/translations";
import { Artwork } from "./Artwork";

export const QueueDrawer: React.FC = () => {
  const {
    queue,
    queueIndex,
    queueOpen,
    settings,
    setQueueOpen,
    playTrack,
    removeFromQueue,
    reorderQueue,
    clearQueue,
  } = useAppStore(
    useShallow((s) => ({
      queue: s.queue,
      queueIndex: s.queueIndex,
      queueOpen: s.queueOpen,
      settings: s.settings,
      setQueueOpen: s.setQueueOpen,
      playTrack: s.playTrack,
      removeFromQueue: s.removeFromQueue,
      reorderQueue: s.reorderQueue,
      clearQueue: s.clearQueue,
    }))
  );
  const t = useT(settings.language);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);

  return (
    <AnimatePresence>
      {queueOpen && (
        <motion.aside
          className="queue-drawer"
          initial={{ opacity: 0, x: 26, scale: 0.98 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: 26, scale: 0.98 }}
          transition={{ type: "spring", stiffness: 420, damping: 34 }}
        >
          <div className="queue-head">
            <div>
              <div style={{ fontSize: 14.5, fontWeight: 800 }}>{t.queueTitle}</div>
              <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 2 }}>
                {t.queueDragHint}
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              {queue.length > 1 && (
                <button
                  className="chrome-pill"
                  style={{ height: 26, fontSize: 11.5 }}
                  onClick={clearQueue}
                >
                  {t.clearQueue}
                </button>
              )}
              <button className="icon-btn" onClick={() => setQueueOpen(false)}>
                <X size={15} />
              </button>
            </div>
          </div>

          <div className="queue-items">
            {queue.length === 0 ? (
              <div
                style={{
                  padding: "42px 18px",
                  textAlign: "center",
                  color: "var(--text-muted)",
                  fontSize: 13,
                  lineHeight: 1.5,
                }}
              >
                <ListMusic size={24} style={{ marginBottom: 10, opacity: 0.5 }} />
                <div>{t.queueEmpty}</div>
              </div>
            ) : (
              queue.map((track, idx) => {
                const isCurrent = idx === queueIndex;
                return (
                  <div
                    key={`${track.id}_${idx}`}
                    className={`queue-row ${isCurrent ? "current" : ""} ${
                      overIdx === idx ? "drag-over" : ""
                    }`}
                    draggable
                    onDragStart={() => setDragIdx(idx)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setOverIdx(idx);
                    }}
                    onDrop={() => {
                      if (dragIdx !== null) reorderQueue(dragIdx, idx);
                      setDragIdx(null);
                      setOverIdx(null);
                    }}
                    onDragEnd={() => {
                      setDragIdx(null);
                      setOverIdx(null);
                    }}
                    onClick={() => void playTrack(track, queue, 0, { queueIndexHint: idx })}
                  >
                    <GripVertical size={14} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
                    <div
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: 7,
                        overflow: "hidden",
                        flexShrink: 0,
                      }}
                    >
                      <Artwork src={track.thumbnail} iconSize={14} />
                    </div>
                    <div className="item-info">
                      <div className="item-title" style={{ fontSize: 13 }}>
                        {track.title}
                      </div>
                      <div className="item-sub" style={{ fontSize: 11.5 }}>
                        {track.artist}
                      </div>
                    </div>
                    {isCurrent ? (
                      <div className="mini-eq" style={{ marginRight: 6 }}>
                        <span />
                        <span />
                        <span />
                      </div>
                    ) : (
                      <button
                        className="icon-btn"
                        style={{ width: 26, height: 26 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeFromQueue(idx);
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {queue.length > 0 && (
            <div
              style={{
                padding: "9px 14px",
                borderTop: "1px solid var(--hairline)",
                fontSize: 11.5,
                color: "var(--text-muted)",
                display: "flex",
                justifyContent: "space-between",
              }}
            >
              <span>
                {queue.length} {t.tracksCount}
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <Play size={10} /> #{queueIndex + 1}
              </span>
            </div>
          )}
        </motion.aside>
      )}
    </AnimatePresence>
  );
};
