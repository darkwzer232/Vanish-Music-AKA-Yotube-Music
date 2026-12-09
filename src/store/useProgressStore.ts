import { create } from "zustand";

export interface PlaybackTick {
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  isBuffering: boolean;
  spectrum: number[];
}

interface ProgressState extends PlaybackTick {
  setTick: (tick: Partial<PlaybackTick>) => void;
}

export const useProgressStore = create<ProgressState>((set) => ({
  currentTime: 0,
  duration: 0,
  isPlaying: false,
  isBuffering: false,
  spectrum: [0.16, 0.28, 0.22, 0.34, 0.18],
  setTick: (tick) => set((s) => ({ ...s, ...tick })),
}));
