import React from "react";
import { AnimatePresence, motion, useDragControls, type PanInfo } from "motion/react";
import { useBackLayer } from "./backStack";

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  /** Shown under the title (e.g. the track a menu is for). */
  header?: React.ReactNode;
  children: React.ReactNode;
  /** Fill most of the screen (queue) instead of hugging the content. */
  tall?: boolean;
}

const SHEET_TRANSITION = { type: "tween", duration: 0.24, ease: [0.2, 0.8, 0.2, 1] } as const;

/** Material-style modal bottom sheet: Back, backdrop tap or a swipe down on the handle closes it. */
export const BottomSheet: React.FC<BottomSheetProps> = ({
  open,
  onClose,
  title,
  header,
  children,
  tall,
}) => {
  useBackLayer(open, onClose);
  const drag = useDragControls();

  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.y > 90 || info.velocity.y > 500) onClose();
  };

  return (
    <AnimatePresence>
      {open && (
        <div className="m-sheet-root" key="sheet">
          <motion.div
            className="m-sheet-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
          />
          <motion.div
            className={`m-sheet ${tall ? "tall" : ""}`}
            role="dialog"
            aria-modal="true"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={SHEET_TRANSITION}
            drag="y"
            dragControls={drag}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.9 }}
            onDragEnd={onDragEnd}
          >
            <div
              className="m-sheet-grab"
              onPointerDown={(e) => {
                if (!(e.target as HTMLElement).closest("button, input, label")) drag.start(e);
              }}
            >
              <div className="m-sheet-handle" />
              {title && <div className="m-sheet-title">{title}</div>}
              {header}
            </div>
            <div className="m-sheet-body">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

interface SheetItemProps {
  icon?: React.ReactNode;
  label: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  danger?: boolean;
  trailing?: React.ReactNode;
}

export const SheetItem: React.FC<SheetItemProps> = ({ icon, label, onClick, active, danger, trailing }) => (
  <button
    className={`m-sheet-item ${active ? "active" : ""} ${danger ? "danger" : ""}`}
    onClick={onClick}
  >
    {icon && <span className="m-sheet-item-icon">{icon}</span>}
    <span className="m-sheet-item-label">{label}</span>
    {trailing}
  </button>
);
