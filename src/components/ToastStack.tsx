import React from "react";
import { AnimatePresence, motion } from "motion/react";
import { useAppStore } from "../store/useAppStore";

export const ToastStack: React.FC = () => {
  const toasts = useAppStore((s) => s.toasts);

  return (
    <div className="toast-stack">
      <AnimatePresence>
        {toasts.map((item) => (
          <motion.div
            key={item.id}
            layout
            initial={{ opacity: 0, y: 12, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.94 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className={`toast-pill ${item.tone || "default"}`}
          >
            {item.text}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
};
